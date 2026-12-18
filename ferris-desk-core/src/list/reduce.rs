//! The list reducer: commands in, next state plus effects out.
//!
//! Split from the parent module so the state types and the transition function
//! stay readable on their own. Everything here is pure: no I/O, no clock, no
//! randomness. The generation protocol the parent module documents applies to
//! [`ListState::generation`] and to every command that requests a page.

use std::collections::HashSet;

use serde::{Deserialize, Serialize};
use serde_json::Value;
use ts_rs::TS;

use crate::effect::{Effect, Intent};
use crate::meta::{DynMeta, list_columns, standard_filter_fields};
use crate::wire::ApiRequest;

use super::{
    BulkProgress, DEFAULT_ORDER, LIST_PAGE_SIZE, ListFilter, ListQuery, ListState, SavedViewState,
    encode, list_request, split_order,
};

/// The order an empty [`ListCommand::SetOrder`] falls back to.
const EMPTY_ORDER: &str = "name asc";

// ────────────────────────────────────────────────────────────────────────────
// Commands
// ────────────────────────────────────────────────────────────────────────────

/// A command the UI dispatches. The only way to mutate [`ListState`].
///
/// Exported to TypeScript as an externally tagged union
/// (`{ "SetFilters": […] }`), which is the shape the wasm facade parses: the
/// tags, their payloads and the `serde` encoding must not drift from it.
// `Loaded` carries a page; boxing it would make every arm of the reducer pay
// for an allocation the adapter frees immediately.
#[allow(clippy::large_enum_variant)]
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[ts(export)]
pub enum ListCommand {
    /// Bind metadata and (optionally) the persisted view, then load page one.
    ///
    /// The restored `search` is kept: the list now owns a server-side search
    /// box, so a term saved with the view is both applied and visible in the
    /// control that can clear it.
    Initialise {
        /// Metadata as raw JSON: `DynMeta` belongs to Core and has no `TS`
        /// derive, so the binding declares it `unknown` and the generated
        /// union stays self-contained. The adapter passes the same object it
        /// received from `load_meta`, unmodified.
        #[ts(type = "unknown")]
        meta: Option<DynMeta>,
        saved: Option<SavedViewState>,
    },
    /// Replace the advanced filters.
    SetFilters(Vec<ListFilter>),
    /// Replace the route-owned fixed filters (a workspace link). They are
    /// applied but never persisted with the user's saved view.
    SetFixedFilters(Vec<ListFilter>),
    /// Replace the quick-row filters.
    SetQuickFilters(Vec<ListFilter>),
    /// Replace the search term.
    SetSearch(String),
    /// Set the order, `"<field> <asc|desc>"`. Blank falls back to `name asc`.
    SetOrder(String),
    /// Order by an explicit field and direction.
    SortBy { field: String, desc: bool },
    /// Cycle one column's direction: none → asc → desc → asc …
    ToggleSort { field: String },
    /// Show only the documents the user liked.
    SetOnlyLiked(bool),
    /// Drop every restriction at once and reload once.
    ClearFiltering,
    /// Show or hide one column. Persists the view; does not reload.
    ToggleColumn { fieldname: String, visible: bool },
    /// Restore every declared column. Persists the view; does not reload.
    ResetColumns,
    /// Change how many rows a page holds. Zero falls back to
    /// [`LIST_PAGE_SIZE`]. Returning to the first page keeps the new size from
    /// landing on an offset the previous size defined.
    SetPageSize(u64),
    /// Jump to a zero-based page, clamped to the pages the last total covers.
    /// Requests a reset at `page * page_size` and clears the selection, since
    /// the checked names may not exist on the target page.
    SetPage(u64),
    /// Append the next page at the current offset.
    NextPage,
    /// Re-read the current query from offset zero, keeping the loaded rows and
    /// the selection until the answer lands.
    Reload,
    /// A list response arrived. `generation` is the token the adapter echoed;
    /// a stale response is dropped.
    Loaded {
        rows: Vec<Value>,
        total: u64,
        /// Whether the request that produced this response was a reset
        /// (`Intent::ListPage { reset: true }`).
        reset: bool,
        generation: u64,
    },
    /// A list request failed. A stale failure is dropped like a stale page.
    Failed { message: String, generation: u64 },
    /// Check or uncheck one row.
    SelectRow { name: String, selected: bool },
    /// Check or uncheck every loaded row. This is the loaded page, not the
    /// whole filtered set: only visible documents may be acted on.
    SelectAllVisible(bool),
    /// Drop the whole selection.
    ClearSelection,
    /// Open the bulk confirmation, if there is something selected and nothing
    /// is running.
    StartBulk,
    /// Close the bulk confirmation without deleting.
    CancelBulk,
    /// Start the bulk delete. Returns **one** request for the whole batch
    /// (`POST /api/data/bulk-delete/{doctype}` with `{ names }`); the adapter
    /// reports its per-document outcome with [`ListCommand::BulkProgressed`] /
    /// [`ListCommand::BulkFinished`] (or [`ListCommand::BulkFailed`] when there
    /// was no runtime at all). The server authorizes each document and never
    /// aborts the batch on the first failure. With nothing loaded to delete the
    /// confirmation simply closes.
    ConfirmBulk,
    /// Report how many batch documents have been answered.
    BulkProgressed { done: usize },
    /// Close the loop: keep the failures selected and reload.
    BulkFinished { failed: Vec<(String, String)> },
    /// Nothing could be attempted: there was no runtime to delete against.
    BulkFailed { message: String },
}

// ────────────────────────────────────────────────────────────────────────────
// Reducer
// ────────────────────────────────────────────────────────────────────────────

/// Reduce one command into the next state plus the effects to execute.
///
/// No I/O, no clock, no randomness: the same state and command always produce
/// the same state and effects. The returned effects are ordered; the adapter
/// executes them in that order.
#[allow(clippy::too_many_lines)] // One flat arm per command is the clearest form.
pub fn reduce(state: &mut ListState, command: ListCommand) -> Vec<Effect> {
    match command {
        ListCommand::Initialise { meta, saved } => initialise(state, meta, saved),
        ListCommand::SetFilters(filters) => {
            state.query.filters = filters;
            reload_after_query_change(state)
        }
        ListCommand::SetFixedFilters(filters) => {
            state.query.fixed_filters = filters;
            reload_after_query_change(state)
        }
        ListCommand::SetQuickFilters(filters) => {
            state.query.quick_filters = filters;
            reload_after_query_change(state)
        }
        ListCommand::SetSearch(search) => {
            state.query.search = search;
            reload_after_query_change(state)
        }
        ListCommand::SetOrder(order) => {
            state.order = normalise_order(&order);
            state.sync_query();
            reload_after_query_change(state)
        }
        ListCommand::SortBy { field, desc } => {
            state.order = order_by_field(&field, desc);
            state.sync_query();
            reload_after_query_change(state)
        }
        ListCommand::ToggleSort { field } => {
            state.order = toggled_order(&state.order, &field);
            state.sync_query();
            reload_after_query_change(state)
        }
        ListCommand::SetOnlyLiked(liked) => {
            state.query.only_liked = liked;
            // `only_liked` is not part of the persisted extras (the list
            // service resets it on every doctype change), so no persist here.
            state.page = 0;
            begin_page(state, true, true)
        }
        ListCommand::ClearFiltering => {
            state.query.filters.clear();
            state.query.quick_filters.clear();
            state.query.search.clear();
            state.query.only_liked = false;
            reload_after_query_change(state)
        }
        ListCommand::ToggleColumn { fieldname, visible } => {
            let all: Vec<String> = state
                .columns
                .iter()
                .map(|column| column.fieldname.clone())
                .collect();
            state.visible_columns =
                toggled_columns(&all, &state.visible_columns, &fieldname, visible);
            persist_effects(state)
        }
        ListCommand::ResetColumns => {
            state.visible_columns.clear();
            persist_effects(state)
        }
        ListCommand::SetPageSize(page_size) => {
            state.page_size = if page_size == 0 {
                u64::from(LIST_PAGE_SIZE)
            } else {
                page_size
            };
            state.page = 0;
            state.sync_query();
            begin_page(state, true, true)
        }
        ListCommand::SetPage(page) => {
            state.page = page.min(state.page_count().saturating_sub(1));
            begin_page(state, true, true)
        }
        ListCommand::NextPage => next_page(state),
        ListCommand::Reload => begin_page(state, true, false),
        ListCommand::Loaded {
            rows,
            total,
            reset,
            generation,
        } => loaded(state, rows, total, reset, generation),
        ListCommand::Failed {
            message,
            generation,
        } => failed(state, message, generation),
        ListCommand::SelectRow { name, selected } => {
            if !name.is_empty() {
                if selected {
                    state.selection.insert(name);
                } else {
                    state.selection.remove(&name);
                }
            }
            Vec::new()
        }
        ListCommand::SelectAllVisible(selected) => {
            for name in state.page_names() {
                if selected {
                    state.selection.insert(name);
                } else {
                    state.selection.remove(&name);
                }
            }
            Vec::new()
        }
        ListCommand::ClearSelection => {
            state.selection.clear();
            Vec::new()
        }
        ListCommand::StartBulk => start_bulk(state),
        ListCommand::CancelBulk => {
            state.bulk_confirm = false;
            Vec::new()
        }
        ListCommand::ConfirmBulk => confirm_bulk(state),
        ListCommand::BulkProgressed { done } => {
            if state.bulk.running {
                state.bulk.done = done.min(state.bulk.total);
            }
            Vec::new()
        }
        ListCommand::BulkFinished { failed } => bulk_finished(state, failed),
        ListCommand::BulkFailed { message } => {
            if state.bulk.running {
                state.bulk.fatal = Some(message);
                state.bulk.done = 0;
                state.bulk.running = false;
            }
            Vec::new()
        }
    }
}

// ────────────────────────────────────────────────────────────────────────────
// Reducer internals
// ────────────────────────────────────────────────────────────────────────────

fn initialise(
    state: &mut ListState,
    meta: Option<DynMeta>,
    saved: Option<SavedViewState>,
) -> Vec<Effect> {
    state.meta = meta;
    state.columns = state.meta.as_ref().map(list_columns).unwrap_or_default();
    state.visible_columns.clear();
    state.query = ListQuery::default();
    state.order = DEFAULT_ORDER.to_string();
    state.page_size = u64::from(LIST_PAGE_SIZE);
    state.page = 0;
    state.rows.clear();
    state.total = 0;
    state.error = None;
    state.loading = false;
    state.loading_more = false;
    state.selection.clear();
    state.bulk = BulkProgress::default();
    state.bulk_confirm = false;
    state.end_reached = false;
    state.saved = None;
    // `generation` is deliberately *not* reset: a response for the previous
    // doctype may still be in flight, and resetting the counter would make its
    // token current again.
    if let Some(saved) = saved {
        state.query.filters.clone_from(&saved.filters);
        state.query.search.clone_from(&saved.search);
        saved.extra.apply_to(state);
        prune_quick_filters(state);
        state.saved = Some(saved);
    }
    state.sync_query();

    let mut effects = persist_effects(state);
    if state.doctype.is_empty() {
        return effects;
    }
    effects.extend(begin_page(state, true, false));
    effects
}

/// Drop quick filters whose field is no longer a standard filter of this
/// doctype. A restored filter for a field the doctype no longer exposes would
/// keep narrowing the result set with no row to show or clear it.
fn prune_quick_filters(state: &mut ListState) {
    let valid: Option<HashSet<String>> = state
        .meta
        .as_ref()
        .filter(|meta| meta.name == state.doctype)
        .map(|meta| {
            standard_filter_fields(meta)
                .into_iter()
                .map(|column| column.fieldname)
                .collect()
        });
    if let Some(valid) = valid {
        state
            .query
            .quick_filters
            .retain(|filter| valid.contains(&filter.field));
    }
}

/// The order string for an explicit field and direction.
fn order_by_field(field: &str, desc: bool) -> String {
    let field = field.trim();
    if field.is_empty() {
        return EMPTY_ORDER.to_string();
    }
    format!("{field} {}", if desc { "desc" } else { "asc" })
}

/// The next order when the user clicks one column.
///
/// Same cycle as `ListService::sort_column`: clicking the sorted field flips
/// it, clicking any other starts at ascending.
fn toggled_order(current_order: &str, field: &str) -> String {
    let (current, desc) = split_order(current_order);
    if current == field {
        order_by_field(field, !desc)
    } else {
        order_by_field(field, false)
    }
}

/// Trim and default an order string coming from a command.
fn normalise_order(order: &str) -> String {
    let order = order.trim();
    if order.is_empty() {
        EMPTY_ORDER.to_string()
    } else {
        order.to_string()
    }
}

/// A query edit always starts the result set over at offset zero and clears
/// the selection: a checked document that the new query filters out must not
/// stay armed for a bulk action.
fn reload_after_query_change(state: &mut ListState) -> Vec<Effect> {
    let mut effects = persist_effects(state);
    state.page = 0;
    effects.extend(begin_page(state, true, true));
    effects
}

/// Claim a generation and emit the request for the current query.
///
/// `reset` requests offset zero and replaces the rows; `!reset` requests the
/// page after the loaded prefix and appends it.
fn begin_page(state: &mut ListState, reset: bool, clear_selection: bool) -> Vec<Effect> {
    if state.doctype.is_empty() {
        state.loading = false;
        state.loading_more = false;
        return Vec::new();
    }
    state.generation = state.generation.saturating_add(1);
    if reset {
        state.query.limit_start = state.page.saturating_mul(state.page_size);
        state.loading = true;
        state.loading_more = false;
        state.end_reached = false;
        if clear_selection {
            state.selection.clear();
        }
    } else {
        // The next page starts exactly where the loaded prefix ends: the
        // accumulated length, not a page counter, so a failed append can simply
        // be retried without skipping rows.
        state.query.limit_start = state.rows.len() as u64;
        state.loading_more = true;
    }
    state.error = None;
    let request = list_request(&state.doctype, &state.query);
    vec![Effect::Request {
        request,
        intent: Intent::ListPage { reset },
    }]
}

/// `load_more` guards, verbatim: nothing to append, one already in flight, a
/// failure on screen, or the end already reached.
fn next_page(state: &mut ListState) -> Vec<Effect> {
    if state.doctype.is_empty()
        || state.loading
        || state.loading_more
        || state.error.is_some()
        || !state.has_more()
    {
        return Vec::new();
    }
    begin_page(state, false, false)
}

fn loaded(
    state: &mut ListState,
    rows: Vec<Value>,
    total: u64,
    reset: bool,
    generation: u64,
) -> Vec<Effect> {
    if generation != state.generation || state.doctype.is_empty() {
        return Vec::new();
    }
    let received = rows.len() as u64;
    if reset {
        state.rows = rows;
        state.loading = false;
    } else {
        state.rows.extend(rows);
    }
    state.loading_more = false;
    state.total = total;
    state.end_reached = received == 0 || state.rows.len() as u64 >= total;
    prune_selection(state);
    Vec::new()
}

fn failed(state: &mut ListState, message: String, generation: u64) -> Vec<Effect> {
    if generation != state.generation || state.doctype.is_empty() {
        return Vec::new();
    }
    // Keep the rows already on screen: a failed page must not blank a list the
    // user can still read.
    state.error = Some(message);
    state.loading = false;
    state.loading_more = false;
    Vec::new()
}

/// Drop selected names that are no longer on screen.
///
/// The current Desk prunes on every row change: a reload after an edit or a
/// shorter page must not leave an invisible document armed for deletion.
fn prune_selection(state: &mut ListState) {
    let visible: HashSet<String> = state.page_names().into_iter().collect();
    state.selection.retain(|name| visible.contains(name));
}

fn start_bulk(state: &mut ListState) -> Vec<Effect> {
    if state.selection.is_empty() || state.bulk.running {
        return Vec::new();
    }
    // The report of a previous attempt is cleared when another one is asked
    // for; otherwise it would reappear behind the dialog, persuasive and wrong.
    state.bulk = BulkProgress::default();
    state.bulk_confirm = true;
    Vec::new()
}

fn confirm_bulk(state: &mut ListState) -> Vec<Effect> {
    if state.bulk.running {
        return Vec::new();
    }
    state.bulk_confirm = false;

    // Second gate: only the rows still loaded can be deleted. The dialog is a
    // separate owner from the table, and a reload that lands between opening
    // it and confirming must not widen the operation to documents the user
    // cannot see.
    let visible: HashSet<String> = state.page_names().into_iter().collect();
    let mut names: Vec<String> = state
        .selection
        .iter()
        .filter(|name| visible.contains(*name))
        .cloned()
        .collect();
    // `HashSet` has no order: sorting makes two attempts over the same
    // selection advance identically.
    names.sort();
    if names.is_empty() {
        return Vec::new();
    }

    state.selection = names.iter().cloned().collect();
    state.bulk = BulkProgress {
        total: names.len(),
        running: true,
        batch: names.clone(),
        ..BulkProgress::default()
    };

    let body = serde_json::json!({ "names": names });
    vec![Effect::Request {
        request: ApiRequest::post(bulk_delete_path(&state.doctype), body),
        intent: Intent::BulkDelete { names },
    }]
}

fn bulk_finished(state: &mut ListState, failed: Vec<(String, String)>) -> Vec<Effect> {
    if !state.bulk.running {
        return Vec::new();
    }
    state.bulk.done = state.bulk.total;
    state.bulk.failed = failed;
    state.bulk.running = false;
    // What failed is still selected: it is exactly what remains to delete, so a
    // retry targets the live documents and not the ones that no longer exist.
    state.selection = state
        .bulk
        .failed
        .iter()
        .map(|(name, _)| name.clone())
        .collect();
    // A reload keeps the selection (the failures) until the answer prunes it.
    begin_page(state, true, false)
}

/// The endpoint the whole batch goes through.
fn bulk_delete_path(doctype: &str) -> String {
    format!("/api/data/bulk-delete/{}", encode(doctype))
}

/// Persist the current view and mirror it into [`ListState::saved`].
fn persist_effects(state: &mut ListState) -> Vec<Effect> {
    if state.doctype.is_empty() {
        return Vec::new();
    }
    let saved = SavedViewState::from_state(state);
    // Serializing a plain struct of strings and vectors cannot fail.
    let value = serde_json::to_string(&saved).unwrap_or_default();
    let key = state.persist_key();
    state.saved = Some(saved);
    vec![Effect::Persist { key, value }]
}

/// The column set after toggling `fieldname`, with the empty set read as "all".
///
/// `visible_columns` stores an empty set for "the declared columns", which is
/// what a fresh view has. Hiding a column from that state must *materialise*
/// the current set first; otherwise `remove` on an empty set would still mean
/// "all" and the column would stay on screen. The last visible column is never
/// removed: an empty table is not a view.
fn toggled_columns(
    all: &[String],
    current: &HashSet<String>,
    fieldname: &str,
    visible: bool,
) -> HashSet<String> {
    // No columns yet (metadata in flight): a toggle has nothing to materialise
    // and must not collapse the set to the one field being turned on.
    if all.is_empty() {
        return current.clone();
    }
    let mut next: HashSet<String> = if current.is_empty() {
        all.iter().cloned().collect()
    } else {
        current.clone()
    };
    if visible {
        next.insert(fieldname.to_string());
    } else if next.len() > 1 {
        next.remove(fieldname);
    }
    next
}
