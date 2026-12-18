//! The list state machine: query, paging, selection and bulk delete.
//!
//! This is the pure port of what `ferris-web` keeps in
//! `views/services/view_core.rs` plus the list-only helpers of
//! `views/services/list_service.rs`. Nothing here fetches, renders or persists:
//! [`reduce`] turns a [`ListCommand`] into the next [`ListState`] and the
//! [`Effect`](crate::effect::Effect)s the adapter must execute.
//!
//! # The generation protocol
//!
//! A list issues overlapping requests: a filter change while page two is in
//! flight, or two quick filter edits. The current Desk claims a [`Generation`]
//! before every fetch and drops any response whose generation is no longer the
//! newest, so a slow first page cannot overwrite a fast second one.
//!
//! The reducer models the same guard with [`ListState::generation`]: every
//! command that asks the server advances it, and the adapter **must echo it
//! back** in [`ListCommand::Loaded`] / [`ListCommand::Failed`]. The value to
//! echo is `state.generation` read immediately after the command returned the
//! `Effect::Request`; the intent carried by the effect (`Intent::ListPage {
//! reset }`) travels alongside as the `reset` flag of [`ListCommand::Loaded`].
//!
//! A response whose generation is not the current one is ignored. That is the
//! only way to keep the rule "the visible rows always belong to the query the
//! user is looking at" once the fetching stopped being reactive.
//!
use std::collections::{HashMap, HashSet};

use serde::{Deserialize, Serialize};
use serde_json::Value;
use ts_rs::TS;

use crate::effect::MessageKey;
use crate::meta::{DynMeta, Filter, FilterOp, ListRequest, record_name};
use ferris_web_shared::meta::Column;

/// Rows fetched by the first request and by every scroll-triggered append.
///
/// Same value as `ferris-web`'s `LIST_PAGE_SIZE`: small enough that the first
/// paint is cheap, large enough to fill a typical viewport before the
/// virtualizer asks for the next page.
pub const LIST_PAGE_SIZE: u32 = 20;

/// The order a list shows when nothing is saved: newest first.
///
/// This is the list view's default (`ListService::new` and `apply_extra` in
/// `list_service.rs`), not [`split_order`]'s neutral fallback.
const DEFAULT_ORDER: &str = "creation desc";

// ────────────────────────────────────────────────────────────────────────────
// Filters
// ────────────────────────────────────────────────────────────────────────────

/// One structural filter, as the UI composes it.
///
/// Mirrors `ferris_schema::contract::list::Filter` field for field so the
/// generated TypeScript comes from a type this crate owns: the contract type
/// lives in Core and cannot derive `TS`, and a command carrying it would leave
/// the Solid app's `dispatch()` untyped.
///
/// The JSON is the contract's, byte for byte — [`ListFilterOp`] keeps the same
/// wire tokens — so a view persisted by the hosted Desk still parses here and
/// vice versa. [`ListFilter::tuple`] produces the exact `[field, op, value, or]`
/// row the engine reads; [`Filter`] remains the boundary type and the
/// conversion between the two is explicit.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct ListFilter {
    pub field: String,
    pub op: ListFilterOp,
    pub value: String,
    /// When `true` the filter starts a new OR group on the server.
    #[serde(default)]
    pub or: bool,
}

impl ListFilter {
    /// The engine's tuple: `(field, op token, value, starts an OR group)`.
    ///
    /// Same rows in the same order as `Filter::tuple`, which is what keeps
    /// `filters_json` emitting the unchanged request body.
    #[must_use]
    pub fn tuple(&self) -> (String, String, String, bool) {
        (
            self.field.clone(),
            self.op.as_str().to_string(),
            self.value.clone(),
            self.or,
        )
    }
}

impl From<Filter> for ListFilter {
    fn from(filter: Filter) -> Self {
        Self {
            field: filter.field,
            op: filter.op.into(),
            value: filter.value,
            or: filter.or,
        }
    }
}

impl From<&Filter> for ListFilter {
    fn from(filter: &Filter) -> Self {
        Self {
            field: filter.field.clone(),
            op: filter.op.into(),
            value: filter.value.clone(),
            or: filter.or,
        }
    }
}

impl From<ListFilter> for Filter {
    fn from(filter: ListFilter) -> Self {
        Self {
            field: filter.field,
            op: filter.op.into(),
            value: filter.value,
            or: filter.or,
        }
    }
}

/// Comparison operator of a [`ListFilter`].
///
/// Mirrors `ferris_schema::contract::list::FilterOp`, including the lowercase
/// wire tokens (`"like"`, `"equals"`, `"in"`, `"gt"`, `"gte"`, `"lt"`,
/// `"lte"`), so a filter written by either side deserializes on the other.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export)]
#[serde(rename_all = "lowercase")]
pub enum ListFilterOp {
    Like,
    Equals,
    In,
    Gt,
    Gte,
    Lt,
    Lte,
}

impl ListFilterOp {
    /// The wire token: the `op` slot of a filter row.
    #[must_use]
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Like => "like",
            Self::Equals => "equals",
            Self::In => "in",
            Self::Gt => "gt",
            Self::Gte => "gte",
            Self::Lt => "lt",
            Self::Lte => "lte",
        }
    }
}

impl From<FilterOp> for ListFilterOp {
    fn from(op: FilterOp) -> Self {
        match op {
            FilterOp::Like => Self::Like,
            FilterOp::Equals => Self::Equals,
            FilterOp::In => Self::In,
            FilterOp::Gt => Self::Gt,
            FilterOp::Gte => Self::Gte,
            FilterOp::Lt => Self::Lt,
            FilterOp::Lte => Self::Lte,
        }
    }
}

impl From<ListFilterOp> for FilterOp {
    fn from(op: ListFilterOp) -> Self {
        match op {
            ListFilterOp::Like => Self::Like,
            ListFilterOp::Equals => Self::Equals,
            ListFilterOp::In => Self::In,
            ListFilterOp::Gt => Self::Gt,
            ListFilterOp::Gte => Self::Gte,
            ListFilterOp::Lt => Self::Lt,
            ListFilterOp::Lte => Self::Lte,
        }
    }
}

// ────────────────────────────────────────────────────────────────────────────
// Query
// ────────────────────────────────────────────────────────────────────────────

/// The neutral list query, the same shape all collection views speak today.
///
/// `filters` is the advanced dropdown; `quick_filters` are the rows outside it.
/// They are kept apart so applying the dropdown never replaces the quick rows,
/// and merged only when the request is built — exactly what
/// `ViewQuery::to_list_params` does.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct ListQuery {
    pub filters: Vec<ListFilter>,
    /// Filters owned by the route (a workspace link's fixed filters). They are
    /// always applied and never persisted with the user's saved view.
    #[serde(default)]
    pub fixed_filters: Vec<ListFilter>,
    /// Filters edited by the quick rows outside the advanced dropdown.
    #[serde(default)]
    pub quick_filters: Vec<ListFilter>,
    pub search: String,
    pub order_by: Option<String>,
    pub limit_start: u64,
    pub limit_page_length: u64,
    pub fields: Option<Vec<String>>,
    /// Show only the documents the user liked (the header heart).
    #[serde(default)]
    pub only_liked: bool,
    /// Fields owned by a concrete view (`group_by`, `date_from`, ...).
    #[serde(default)]
    pub extra: HashMap<String, String>,
}

impl ListQuery {
    /// The structural filter tuples of every filter list, as the engine reads
    /// them. Fixed filters come first so a route-owned restriction cannot be
    /// dropped by an OR group the user starts. `None` when there is nothing to
    /// filter by.
    fn filters_json(&self) -> Option<String> {
        let active: Vec<(String, String, String, bool)> = self
            .fixed_filters
            .iter()
            .chain(self.filters.iter())
            .chain(self.quick_filters.iter())
            .map(ListFilter::tuple)
            .collect();
        if active.is_empty() {
            None
        } else {
            serde_json::to_string(&active).ok()
        }
    }

    /// The search term as the request carries it: whitespace-only is no term.
    fn search_value(&self) -> Option<String> {
        (!self.search.trim().is_empty()).then(|| self.search.clone())
    }

    /// The body the Desk posts to `POST /api/resource/{doctype}/list`.
    ///
    /// Field-for-field the current `ViewQuery::to_list_params`: both filter
    /// lists merged, empty filters sent as `None`, a blank search as `None`,
    /// `only_liked` only when set.
    #[must_use]
    pub fn to_list_params(&self) -> ListRequest {
        ListRequest {
            limit_start: self.limit_start,
            limit_page_length: self.limit_page_length,
            filters: self.filters_json(),
            order_by: self.order_by.clone(),
            fields: self.fields.clone(),
            search: self.search_value(),
            only_liked: self.only_liked.then_some(true),
            cursor: None,
        }
    }
}

/// Parse `"fieldname asc|desc"` into `(fieldname, is_desc)`.
///
/// A missing direction is ascending; an empty or blank string is `name`
/// ascending. The wire token is case-insensitive (`ASC`, `Desc`).
///
/// # Examples
///
/// ```
/// use ferris_desk_core::list::split_order;
///
/// assert_eq!(split_order("creation desc"), ("creation".to_string(), true));
/// assert_eq!(split_order("name"), ("name".to_string(), false));
/// assert_eq!(split_order(""), ("name".to_string(), false));
/// ```
#[must_use]
pub fn split_order(order: &str) -> (String, bool) {
    let mut tokens = order.split_whitespace();
    let field = tokens.next().unwrap_or("name").to_string();
    let desc = tokens
        .next()
        .is_some_and(|direction| direction.eq_ignore_ascii_case("desc"));
    (field, desc)
}

/// The request that loads one page.
///
/// The server exposes `POST /api/resource/{doctype}/list` with a
/// [`ListRequest`] body — there is no GET query-string form of that route, and
/// inventing one would make the new UI talk to an endpoint nobody serves. The
/// body is therefore the same one `ferris-web`'s `api_list` posts today.
#[must_use]
pub fn list_request(doctype: &str, query: &ListQuery) -> crate::wire::ApiRequest {
    let body = serde_json::to_value(query.to_list_params()).unwrap_or(Value::Null);
    crate::wire::ApiRequest::post(format!("/api/resource/{}/list", encode(doctype)), body)
}

/// Percent-encode one path segment or query value with the shared encoder.
fn encode(value: &str) -> String {
    ferris_web_shared::route::path_segment(value)
}

// ────────────────────────────────────────────────────────────────────────────
// Persistence
// ────────────────────────────────────────────────────────────────────────────

/// The key of a view's persisted entry.
///
/// Identical to `view_key` in `view_core.rs`: one entry per module, doctype and
/// view, so two doctypes sharing the list view never overwrite each other.
#[must_use]
pub fn view_key(module: &str, doctype: &str, view_id: &str) -> String {
    format!("ferris.view.{module}.{doctype}.{view_id}")
}

/// The list-specific slice of a persisted view's `extra`.
///
/// Kept byte-compatible with `ListExtra` in `list_service.rs`: the same three
/// keys, under the same names, inside `SavedView.extra`. A save written before
/// quick filters existed still parses (the missing key is `None`).
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct SavedListState {
    #[serde(default)]
    pub order_by: Option<String>,
    #[serde(default)]
    pub visible_columns: Option<Vec<String>>,
    /// The filters made in the quick rows. The advanced dropdown persists in
    /// [`SavedViewState::filters`]; keeping these here is what lets the two
    /// coexist.
    #[serde(default)]
    pub quick_filters: Option<Vec<ListFilter>>,
}

impl SavedListState {
    /// Write the stored extras over the list's own state.
    ///
    /// Unconditional on purpose, exactly like `apply_extra`: a doctype with
    /// nothing saved gets the defaults back instead of inheriting the previous
    /// doctype's columns and order.
    pub fn apply_to(&self, state: &mut ListState) {
        state.order = match self.order_by.as_deref() {
            Some(order) if !order.is_empty() => order.to_string(),
            _ => DEFAULT_ORDER.to_string(),
        };
        state.visible_columns = self
            .visible_columns
            .as_ref()
            .map(|columns| columns.iter().cloned().collect())
            .unwrap_or_default();
        state.query.quick_filters = self.quick_filters.clone().unwrap_or_default();
        state.sync_query();
    }

    /// The extras as the current state would persist them.
    ///
    /// `visible_columns` is sorted: the current Desk stored a `HashSet`'s
    /// iteration order, which made an unchanged view rewrite its entry with a
    /// different array every session.
    #[must_use]
    pub fn from_state(state: &ListState) -> Self {
        let mut visible: Vec<String> = state.visible_columns.iter().cloned().collect();
        visible.sort();
        Self {
            order_by: Some(state.order.clone()),
            visible_columns: Some(visible),
            quick_filters: Some(state.query.quick_filters.clone()),
        }
    }
}

/// The whole persisted entry of a view (`SavedView` today): advanced filters,
/// the search term and the view-owned extras.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct SavedViewState {
    #[serde(default)]
    pub filters: Vec<ListFilter>,
    #[serde(default)]
    pub search: String,
    #[serde(default)]
    pub extra: SavedListState,
}

impl SavedViewState {
    /// The entry as the current state would persist it.
    #[must_use]
    pub fn from_state(state: &ListState) -> Self {
        Self {
            filters: state.query.filters.clone(),
            search: state.query.search.clone(),
            extra: SavedListState::from_state(state),
        }
    }
}

// ────────────────────────────────────────────────────────────────────────────
// Bulk progress
// ────────────────────────────────────────────────────────────────────────────

/// Progress of the list's bulk delete.
///
/// The port of `view_core/bulk.rs`. The loop is sequential on purpose: each
/// response is attributable to its document, so a partial failure keeps both
/// the name and the reason. The reducer carries the progress; the adapter runs
/// the deletes and reports each outcome.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct BulkProgress {
    /// Documents the batch covers when it started.
    pub total: usize,
    /// Requests already answered, failed or not.
    pub done: usize,
    /// The documents that could not be deleted, with the server's reason.
    pub failed: Vec<(String, String)>,
    /// `true` while the loop is running.
    pub running: bool,
    /// A failure before the loop: there was no runtime to delete against. Not a
    /// document that failed — none was attempted — and saying otherwise would
    /// be a different, larger lie.
    pub fatal: Option<String>,
    /// The documents this batch deletes, sorted.
    ///
    /// The adapter reads this list when [`ListCommand::ConfirmBulk`] returns;
    /// keeping it in the state is what lets it resume or retry without
    /// recomputing the selection that started the loop.
    pub batch: Vec<String>,
}

impl BulkProgress {
    /// The banner message for the last run, as a catalogue key.
    ///
    /// Nothing is reported while the loop runs: `failed` grows document by
    /// document and a banner rewritten under the user's eyes — changing length
    /// as it goes — informs nobody. The progress line carries that.
    ///
    /// A fatal stop and a per-document failure get different keys: retrying
    /// fixes the second and not the first.
    #[must_use]
    pub fn failure_key(&self) -> Option<MessageKey> {
        if self.running {
            return None;
        }
        if let Some(fatal) = &self.fatal {
            return Some(MessageKey::new("components.bulk.fatal").with_arg("reason", fatal));
        }
        if self.failed.is_empty() {
            return None;
        }
        let lines = self
            .failed
            .iter()
            .map(|(name, reason)| format!("{name}: {reason}"))
            .collect::<Vec<_>>()
            .join("; ");
        Some(
            MessageKey::new("components.bulk.partial")
                .with_arg("failed", self.failed.len().to_string())
                .with_arg("total", self.total.to_string())
                .with_arg("lines", lines),
        )
    }
}

// ────────────────────────────────────────────────────────────────────────────
// State
// ────────────────────────────────────────────────────────────────────────────

/// The list state. Every field is plain data.
///
/// The booleans are the independent facts a list renders (first page in
/// flight, append in flight, confirmation open, end reached); collapsing them
/// into enums would invent states the Desk does not have.
#[allow(clippy::struct_excessive_bools)]
#[derive(Debug, Clone)]
pub struct ListState {
    pub doctype: String,
    pub module: String,
    pub view_id: String,
    /// Metadata of `doctype`, when it has arrived.
    pub meta: Option<DynMeta>,
    /// The query the next request would carry.
    pub query: ListQuery,
    /// The list's order, `"<field> <asc|desc>"`. Mirrored into
    /// [`ListQuery::order_by`] by [`Self::sync_query`].
    pub order: String,
    /// Rows per request. Mirrored into [`ListQuery::limit_page_length`].
    pub page_size: u64,
    /// The visible page, zero-based. Mirrored into [`ListQuery::limit_start`]
    /// as `page * page_size` when a page is requested.
    pub page: u64,
    /// The loaded rows, in server order.
    pub rows: Vec<Value>,
    /// The server's total for the current query, beyond the loaded prefix.
    pub total: u64,
    /// The first page (or a reset) is in flight.
    pub loading: bool,
    /// An appended page is in flight.
    pub loading_more: bool,
    /// The last request's failure, if any.
    pub error: Option<String>,
    /// Every column the metadata declares for the list.
    pub columns: Vec<Column>,
    /// The columns the user kept. Empty means "all", which is what a fresh
    /// view has; hiding the first column materialises the set.
    pub visible_columns: HashSet<String>,
    /// Selected document names. A name is the document's primary key.
    pub selection: HashSet<String>,
    /// Bulk delete progress.
    pub bulk: BulkProgress,
    /// `true` while the bulk confirmation is on screen.
    pub bulk_confirm: bool,
    /// The last persisted view this state was loaded from or saved as.
    pub saved: Option<SavedViewState>,
    /// The newest request's token. Adapters must echo it on the response;
    /// see the module docs.
    pub generation: u64,
    /// The server answered with an empty page or with everything it had, so
    /// asking for another one would loop forever.
    pub end_reached: bool,
}

impl Default for ListState {
    fn default() -> Self {
        Self::new("", "", "")
    }
}

impl ListState {
    /// A list bound to one module, doctype and view.
    #[must_use]
    pub fn new(
        doctype: impl Into<String>,
        module: impl Into<String>,
        view_id: impl Into<String>,
    ) -> Self {
        Self {
            doctype: doctype.into(),
            module: module.into(),
            view_id: view_id.into(),
            meta: None,
            query: ListQuery {
                limit_page_length: u64::from(LIST_PAGE_SIZE),
                order_by: Some(DEFAULT_ORDER.to_string()),
                ..ListQuery::default()
            },
            order: DEFAULT_ORDER.to_string(),
            page_size: u64::from(LIST_PAGE_SIZE),
            page: 0,
            rows: Vec::new(),
            total: 0,
            loading: false,
            loading_more: false,
            error: None,
            columns: Vec::new(),
            visible_columns: HashSet::new(),
            selection: HashSet::new(),
            bulk: BulkProgress::default(),
            bulk_confirm: false,
            saved: None,
            generation: 0,
            end_reached: false,
        }
    }

    /// Whether another page is available.
    ///
    /// The server may report a total larger than the rows it is willing to
    /// return (or answer an offset with an empty page); [`Self::end_reached`]
    /// stops the loop in that case, exactly as `use_infinite_list_data` does.
    #[must_use]
    pub const fn has_more(&self) -> bool {
        !self.end_reached && (self.rows.len() as u64) < self.total
    }

    /// Number of pages the last server total covers. An empty list is one page,
    /// not zero, so the pager never renders "page 1 of 0".
    #[must_use]
    pub const fn page_count(&self) -> u64 {
        let size = if self.page_size == 0 {
            1
        } else {
            self.page_size
        };
        if self.total == 0 {
            1
        } else {
            self.total.div_ceil(size)
        }
    }

    /// The document names of the loaded rows, in order, skipping rows with no
    /// `name`.
    #[must_use]
    pub fn page_names(&self) -> Vec<String> {
        self.rows
            .iter()
            .map(record_name)
            .filter(|name| !name.is_empty())
            .collect()
    }

    /// Whether every loaded row is selected. An empty page is never "all
    /// selected".
    #[must_use]
    pub fn all_page_checked(&self) -> bool {
        let names = self.page_names();
        !names.is_empty() && names.iter().all(|name| self.selection.contains(name))
    }

    /// The selected names, sorted.
    #[must_use]
    pub fn selected_names(&self) -> Vec<String> {
        let mut names: Vec<String> = self.selection.iter().cloned().collect();
        names.sort();
        names
    }

    /// The columns to draw: all of them while nothing is hidden, otherwise the
    /// kept ones in metadata order.
    #[must_use]
    pub fn visible_columns(&self) -> Vec<Column> {
        if self.visible_columns.is_empty() {
            self.columns.clone()
        } else {
            self.columns
                .iter()
                .filter(|column| self.visible_columns.contains(&column.fieldname))
                .cloned()
                .collect()
        }
    }

    /// The storage key of this view.
    #[must_use]
    pub fn persist_key(&self) -> String {
        view_key(&self.module, &self.doctype, &self.view_id)
    }

    /// The projection the UI renders.
    #[must_use]
    pub fn view(&self) -> ListView {
        ListView {
            doctype: self.doctype.clone(),
            columns: self
                .visible_columns()
                .iter()
                .map(ListColumn::from)
                .collect(),
            rows: self.rows.clone(),
            total: self.total,
            loading: self.loading,
            loading_more: self.loading_more,
            error: self.error.clone(),
            selection_count: self.selection.len(),
            selected: self.selected_names(),
            all_page_checked: self.all_page_checked(),
            has_more: self.has_more(),
            page_size: self.page_size,
            page: self.page,
            page_count: self.page_count(),
            only_liked: self.query.only_liked,
            order: self.order.clone(),
            sort: split_order(&self.order),
            bulk_confirm: self.bulk_confirm,
            bulk_running: self.bulk.running,
            bulk_failure: self.bulk.failure_key(),
            bulk_progress: self.bulk.clone(),
        }
    }

    /// Copy the list-owned fields into the neutral query.
    fn sync_query(&mut self) {
        self.query.limit_page_length = self.page_size;
        self.query.order_by = Some(self.order.clone());
    }
}

/// One column as the renderer needs it.
///
/// Mirrors `ferris_web_shared::meta::Column` so the generated TypeScript comes
/// from a type this crate owns. The metadata helper stays in Core; the view
/// type is the Desk's, which is what lets `#[ts(export)]` describe it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct ListColumn {
    pub fieldname: String,
    pub label: String,
    #[serde(default)]
    pub width: Option<String>,
    #[serde(default)]
    pub sortable: bool,
    #[serde(default)]
    pub fieldtype: String,
    #[serde(default)]
    pub options: Option<String>,
}

impl From<&Column> for ListColumn {
    fn from(column: &Column) -> Self {
        Self {
            fieldname: column.fieldname.clone(),
            label: column.label.clone(),
            width: column.width.clone(),
            sortable: column.sortable,
            fieldtype: column.fieldtype.clone(),
            options: column.options.clone(),
        }
    }
}

/// The projection the UI renders: data, never a second source of truth.
// `rows` are JSON: `serde_json::Value` carries floats and cannot be `Eq`.
#[allow(clippy::struct_excessive_bools, clippy::derive_partial_eq_without_eq)]
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct ListView {
    /// The doctype the rows belong to.
    pub doctype: String,
    /// The columns to draw, in metadata order.
    pub columns: Vec<ListColumn>,
    pub rows: Vec<Value>,
    pub total: u64,
    pub loading: bool,
    pub loading_more: bool,
    pub error: Option<String>,
    pub selection_count: usize,
    /// The selected document names, sorted.
    pub selected: Vec<String>,
    /// Every loaded row is selected.
    pub all_page_checked: bool,
    pub has_more: bool,
    /// Rows per request, as [`ListState::page_size`] holds it.
    pub page_size: u64,
    /// The visible page, zero-based. The pager paints `page + 1`.
    pub page: u64,
    /// Pages covered by [`Self::total`]; an empty list is one page.
    pub page_count: u64,
    /// Only the documents the user liked are shown.
    pub only_liked: bool,
    /// `"<field> <asc|desc>"`.
    pub order: String,
    /// The same order split into `(field, is_desc)`.
    pub sort: (String, bool),
    pub bulk_confirm: bool,
    pub bulk_running: bool,
    /// The bulk delete report, ready to paint, or `None` when there is nothing
    /// to say (still running, all succeeded, never started).
    pub bulk_failure: Option<MessageKey>,
    /// The whole bulk progress of the last batch: `done`/`total` for the
    /// "Deleting {done} of {total}…" banner, the failures with their reasons,
    /// the fatal stop and whether the loop is still running.
    pub bulk_progress: BulkProgress,
}

mod reduce;

pub use reduce::{ListCommand, reduce};

#[cfg(test)]
mod tests;
