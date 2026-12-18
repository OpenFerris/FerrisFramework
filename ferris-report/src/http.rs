//! Report endpoints: run and export a saved `Report` (Query or Script Report).
//!
//! A `Report` document holds a parameterised SQL query (`:fieldname`
//! placeholders) and its source `ref_doctype`. Running one is gated twice:
//!
//! 1. the `Report` row's `allowed_roles` admits the caller (empty = `System
//!    Manager` only), and
//! 2. the caller needs [`Permission::Report`] on the declared source DocType —
//!    the same right Frappe uses to decide who may run a report over a DocType.
//!
//! The engine then validates the stored SQL as a **single read-only statement**,
//! wraps it in a row cap and runs it under a deadline (`ReportEngine::run`), so
//! a "report" cannot mutate data or materialise a table without bound. That
//! read-only check is the guard: the engine's read guard proves the caller may
//! read the *declared* source DocType, but it is not a table-level sandbox — a
//! query that names another table can still read it, which is why the report
//! row itself is administrator-authored.
//!
//! A `Query Report` declares its filters through the query's placeholders
//! (`:status` becomes a filter named `status`), so the client may pass exactly
//! those and nothing else. A `Script Report` declares them in the
//! `Report.filters` JSON (`ferris_schema::report_filters`); before the script
//! runs, every value is checked against that declaration — required, type,
//! `Select` choice and `Link` text — and a failure is a `422` naming the
//! filter. An undeclared key is refused the same way in both paths.
//!
//! `GET /api/report` and `GET /api/report/{name}` publish the declaration —
//! name, label, type, default and "required" of each filter — so the Desk can
//! paint the controls before running anything. They never publish the SQL or
//! the script: both stay server-side, exactly like `Report.query` is
//! administrator authored. A `List Report` stores its own JSON definition in
//! `query` and has no separate filter declaration, so it answers an empty list.
//! The stored declaration is validated again when the row is saved
//! (`ferris_api::report_filters::install`); a legacy row that predates that
//! check fails when it is run, with the entry and field the parser names.
//!
//! A `Script Report` is Rhai. It runs on a blocking thread and its `query(sql)`
//! is routed back through `ReportEngine::run` on a synthetic report with the
//! saved `ref_doctype`, so the single-read-only-statement rule, the row cap, the
//! deadline and the `Report` permission all still apply. A Custom Report remains
//! declared and is not executed.
//!
//! A **prepared report** is the asynchronous form of the same run:
//! `POST /api/report/{name}/prepare` validates the definition and its filters,
//! stores a `Queued` run and hands a job to the host's queue; the worker runs it
//! as the account that asked, and the rows are stored in pages. The Desk polls
//! `GET /api/report/prepared/{id}` and reads one page at a time from
//! `GET /api/report/prepared/{id}/rows`, so a 50k-row report never blocks a
//! request or the UI. `DELETE /api/report/prepared/{id}` cancels a queued run
//! and forgets a finished one.
//!
//! The prepared runner keeps the interactive cap (10k rows) and the prepared
//! cap (50k rows): preparing is the path for a result too large for a table,
//! and it is still bounded by the same deadline.

use std::sync::Arc;
use std::sync::OnceLock;
use std::time::Duration;

use crate::{
    ExportFormat, QueryReport, ReportEngine, ReportResult, export_rows, job::PREPARED_REPORT_JOB,
    query::declared_filters, script::run_script_report,
};
use axum::{
    Json,
    body::Body,
    extract::{Path, Query, State},
    http::{HeaderValue, StatusCode, header},
    response::{IntoResponse, Response},
};
use ferris_auth::middleware::AuthenticatedUser;
use ferris_core::{
    AuthzError, Error, Permission, Resource, Result, ValidationError, Value,
    permissions::{SYSTEM_MANAGER_ROLE, check_permission, is_superuser},
    ports::{JobRequest, QueuePort, ServiceHandles},
};
use ferris_db::Db;
use ferris_document::{DocumentEngine, EngineContext, ListQuery};
use ferris_schema::report_filters::{
    DeclarativeFilter, parse_declarative_filters, validate_filter_values,
};
use serde::Deserialize;
use serde_json::json;

use crate::query::{
    DEFAULT_QUERY_TIMEOUT, DEFAULT_ROW_LIMIT, MAX_ROW_LIMIT, PreparedReport, PreparedReportPage,
    PreparedReportStatus, PreparedStore,
};

use ferris_api::{ApiState, ModuleState, OpenApiFragment};

/// The `DocType` holding saved report definitions.
const REPORT: &str = "Report";

/// JSON body of `POST /api/report/{name}/run`.
#[derive(Debug, Default, Deserialize)]
pub struct RunRequest {
    /// Values for the query's `:placeholders`. Undeclared keys are rejected.
    #[serde(default)]
    pub filters: Option<Value>,
}

/// Query string of `GET /api/report/{name}/export`.
#[derive(Debug, Default, Deserialize)]
pub struct ExportQuery {
    /// `csv` (default), `tsv`, `md`/`markdown`, `html` or `json`.
    #[serde(default)]
    pub format: Option<String>,
    /// Filters as a JSON object in one query parameter
    /// (`?filters=%7B%22status%22%3A%22open%22%7D`).
    #[serde(default)]
    pub filters: Option<String>,
}

/// Query string of `GET /api/report/prepared/{id}/rows`.
#[derive(Debug, Default, Deserialize)]
pub struct RowsQuery {
    /// 1-based page; the default is the first page.
    #[serde(default)]
    pub page: Option<usize>,
}

/// Query string of `GET /api/report/prepared/{id}/export`.
#[derive(Debug, Default, Deserialize)]
pub struct PreparedExportQuery {
    /// `csv` (default), `tsv`, `md`/`markdown`, `html` or `json`.
    #[serde(default)]
    pub format: Option<String>,
}

/// The runtime a `ReportModule` needs for background work.
///
/// `ferris-report` does not own a queue: the host installs the `QueuePort` in
/// `Module::boot`, and this cell hands the same handle to the prepare handler.
/// An API-only process that never installed one answers a typed error instead
/// of dropping the run.
#[derive(Debug, Clone, Default)]
pub struct PreparedRuntime {
    handles: Arc<OnceLock<ServiceHandles>>,
}

impl PreparedRuntime {
    #[must_use]
    pub fn new(handles: ServiceHandles) -> Self {
        let cell = OnceLock::new();
        let _ = cell.set(handles);
        Self {
            handles: Arc::new(cell),
        }
    }

    fn install(&self, handles: ServiceHandles) -> bool {
        self.handles.set(handles).is_ok()
    }

    fn queue(&self) -> Option<Arc<dyn QueuePort>> {
        self.handles.get().and_then(ServiceHandles::queue)
    }
}

/// `POST /api/report/{name}/prepare`.
pub async fn prepare(
    State(state): State<Arc<ApiState>>,
    user: AuthenticatedUser,
    Path(name): Path<String>,
    axum::Extension(runtime): axum::Extension<PreparedRuntime>,
    Json(request): Json<RunRequest>,
) -> Response {
    let filters = request.filters.unwrap_or_else(empty_filters);
    match queue_prepared(&state, &user.0, &name, &filters, &runtime).await {
        Ok(prepared) => (StatusCode::CREATED, Json(prepared_detail(&prepared))).into_response(),
        Err(error) => report_error_response(error),
    }
}

/// `GET /api/report/prepared` — the prepared reports the caller may see.
pub async fn prepared_list(
    State(state): State<Arc<ApiState>>,
    user: AuthenticatedUser,
) -> Response {
    match list_prepared(&state.pool, &user.0, 200).await {
        Ok(reports) => Json(reports).into_response(),
        Err(error) => ferris_api::router::error_response(error),
    }
}

/// `GET /api/report/prepared/{id}` — status and coarse progress.
pub async fn prepared_status(
    State(state): State<Arc<ApiState>>,
    user: AuthenticatedUser,
    Path(id): Path<String>,
) -> Response {
    match load_prepared(&state.pool, &user.0, &id).await {
        Ok(prepared) => Json(prepared_detail(&prepared)).into_response(),
        Err(error) => ferris_api::router::error_response(error),
    }
}

/// `GET /api/report/prepared/{id}/rows?page=N` — one page of the stored result.
pub async fn prepared_rows(
    State(state): State<Arc<ApiState>>,
    user: AuthenticatedUser,
    Path(id): Path<String>,
    Query(query): Query<RowsQuery>,
) -> Response {
    match page_prepared(&state.pool, &user.0, &id, query.page.unwrap_or(1)).await {
        Ok(page) => Json(page).into_response(),
        Err(error) => ferris_api::router::error_response(error),
    }
}

/// `DELETE /api/report/prepared/{id}` — cancel a queued/running run or forget a
/// finished one.
pub async fn prepared_delete(
    State(state): State<Arc<ApiState>>,
    user: AuthenticatedUser,
    Path(id): Path<String>,
) -> Response {
    match cancel_prepared(&state.pool, &user.0, &id).await {
        Ok(()) => StatusCode::NO_CONTENT.into_response(),
        Err(error) => ferris_api::router::error_response(error),
    }
}

/// `GET /api/report/prepared/{id}/export?format=...` — the stored result as a
/// file. It never re-runs the report: the pages on disk are the answer.
pub async fn prepared_export(
    State(state): State<Arc<ApiState>>,
    user: AuthenticatedUser,
    Path(id): Path<String>,
    Query(query): Query<PreparedExportQuery>,
) -> Response {
    let format = match parse_export_format(query.format.as_deref()) {
        Ok(format) => format,
        Err(error) => return ferris_api::router::error_response(error),
    };
    match export_prepared(&state.pool, &user.0, &id, format).await {
        Ok((bytes, name)) => file_response(bytes, &name, format),
        Err(error) => ferris_api::router::error_response(error),
    }
}

/// `POST /api/report/{name}/run`.
pub async fn run(
    State(state): State<Arc<ApiState>>,
    user: AuthenticatedUser,
    Path(name): Path<String>,
    Json(request): Json<RunRequest>,
) -> Response {
    let filters = request.filters.unwrap_or_else(empty_filters);
    match run_report(&state.pool, &user.0, &name, &filters).await {
        Ok(result) => Json(result).into_response(),
        Err(error) => report_error_response(error),
    }
}

/// `GET /api/report/{name}/export?format=...`.
pub async fn export(
    State(state): State<Arc<ApiState>>,
    user: AuthenticatedUser,
    Path(name): Path<String>,
    Query(query): Query<ExportQuery>,
) -> Response {
    let format = match parse_export_format(query.format.as_deref()) {
        Ok(format) => format,
        Err(error) => return ferris_api::router::error_response(error),
    };
    let filters = match query.filters.as_deref() {
        Some(raw) => match serde_json::from_str::<Value>(raw) {
            Ok(value) => value,
            Err(error) => {
                return ferris_api::router::error_response(Error::Validation(
                    ValidationError::Invalid(format!("`filters` is not valid JSON: {error}")),
                ));
            }
        },
        None => empty_filters(),
    };
    match export_report(&state.pool, &user.0, &name, &filters, format).await {
        Ok(bytes) => file_response(bytes, &name, format),
        Err(error) => report_error_response(error),
    }
}

/// `GET /api/report` — the reports the caller may read.
pub async fn list(State(state): State<Arc<ApiState>>, user: AuthenticatedUser) -> Response {
    match available_reports(&state.pool, &user.0).await {
        Ok(reports) => Json(reports).into_response(),
        Err(error) => ferris_api::router::error_response(error),
    }
}

/// `GET /api/report/{name}` — one saved definition the caller may read.
pub async fn definition(
    State(state): State<Arc<ApiState>>,
    user: AuthenticatedUser,
    Path(name): Path<String>,
) -> Response {
    match report_definition(&state.pool, &user.0, &name).await {
        Ok(report) => Json(report).into_response(),
        Err(error) => ferris_api::router::error_response(error),
    }
}

/// Run a saved report as `user`.
///
/// This is the shared entry point behind `POST /api/report/{name}/run` and the
/// `report.run` base method: the `Report` row, its `allowed_roles`, the
/// `ref_doctype` permission and the single read-only statement rule are decided
/// here once, not per surface.
///
/// # Errors
///
/// A permission error when the caller cannot read the `Report` row or lacks
/// `Report` on its source `DocType`, a validation error for an unsupported
/// report type or a malformed/undeclared filter, or the database error of the
/// query.
#[allow(clippy::result_large_err)]
pub async fn run_report(
    db: &Db,
    user: &ferris_core::User,
    name: &str,
    filters: &Value,
) -> Result<ReportResult> {
    run_report_bounded(
        db,
        user,
        name,
        filters,
        DEFAULT_ROW_LIMIT,
        DEFAULT_QUERY_TIMEOUT,
    )
    .await
}

/// Run a saved report for the prepared worker.
///
/// Same gates as [`run_report`], with the prepared ceiling (50k) instead of the
/// interactive one (10k). A result too large for the Desk table can still be
/// prepared and paged, and the deadline is unchanged.
///
/// # Errors
///
/// Same as [`run_report`].
#[allow(clippy::result_large_err)]
pub async fn run_prepared_report(
    db: &Db,
    user: &ferris_core::User,
    name: &str,
    filters: &Value,
) -> Result<ReportResult> {
    run_report_bounded(
        db,
        user,
        name,
        filters,
        MAX_ROW_LIMIT,
        DEFAULT_QUERY_TIMEOUT,
    )
    .await
}

#[allow(clippy::result_large_err)]
async fn run_report_bounded(
    db: &Db,
    user: &ferris_core::User,
    name: &str,
    filters: &Value,
    row_limit: u64,
    timeout: Duration,
) -> Result<ReportResult> {
    let (doc, engine) = prepared_report(db, user, name, row_limit, timeout).await?;
    run_saved(name, &doc, engine, filters).await
}

/// Export a saved report as `user`.
///
/// # Errors
///
/// Same as [`run_report`], plus the export writer's serialization error.
pub(crate) async fn export_report(
    db: &Db,
    user: &ferris_core::User,
    name: &str,
    filters: &Value,
    format: ExportFormat,
) -> Result<Vec<u8>> {
    let (doc, engine) =
        prepared_report(db, user, name, DEFAULT_ROW_LIMIT, DEFAULT_QUERY_TIMEOUT).await?;
    let result = run_saved(name, &doc, engine, filters).await?;
    // The script path and the query path share the writer, so formula
    // neutralisation and quoting behave identically.
    export_rows(&result, format)
}

/// A `System Manager` context used to read the `Report` row **after** the
/// native role check.
///
/// The `Report` DocType itself stays administrator-only so the generic
/// resource route never discloses stored SQL or scripts. The report endpoints
/// are the deliberate narrower surface: they read the row as the service,
/// enforce `Report.allowed_roles` on the caller, and still require the
/// `Report` right on `ref_doctype` before running anything.
fn report_service_user() -> ferris_core::User {
    let mut user =
        ferris_core::User::system_user("report-service@local".to_string(), "Report".to_string());
    user.roles = vec![SYSTEM_MANAGER_ROLE.to_string()];
    user
}

/// Whether `user` may open the saved `doc` through the native report routes.
///
/// `allowed_roles` is a JSON array on the `Report` row. An empty list means
/// "System Manager only" (default deny); `All` means every authenticated
/// caller. A superuser always sees every report.
fn report_roles_allow(doc: &Value, user: &ferris_core::User) -> bool {
    if is_superuser(user) {
        return true;
    }
    let roles: Vec<String> = match doc.get("allowed_roles") {
        Some(Value::String(raw)) => serde_json::from_str(raw.trim()).unwrap_or_default(),
        Some(Value::Array(items)) => items
            .iter()
            .filter_map(|item| item.as_str().map(str::to_string))
            .collect(),
        _ => Vec::new(),
    };
    roles
        .iter()
        .any(|role| role == "All" || user.roles.iter().any(|held| held == role))
}

/// What `GET /api/report` returns: the definition fields a caller needs to
/// choose a report, not the SQL.
///
/// This is the public entry point for a host surface (the `report.list` base
/// method) that must apply the same `allowed_roles` filter as the HTTP route;
/// it never publishes `query` or `script`.
///
/// # Errors
///
/// The database error of listing the `Report` rows, or of reading their
/// effective metadata.
#[allow(clippy::result_large_err)]
pub async fn available_reports(db: &Db, user: &ferris_core::User) -> Result<Vec<Value>> {
    let meta = ferris_api::store::effective_meta(db, REPORT).await?;
    let mut ctx = EngineContext::new(REPORT.to_string(), "");
    ctx.meta = meta.as_ref();
    ctx.user = Some(report_service_user());
    let query = ListQuery {
        limit: Some(200),
        order_by: Some("modified desc".to_string()),
        ..Default::default()
    };
    let (docs, _) = DocumentEngine::new(db.clone()).list(&ctx, &query).await?;
    Ok(docs
        .iter()
        .filter(|doc| !doc_bool(doc, "disabled") && report_roles_allow(doc, user))
        .map(definition_summary)
        .collect())
}

/// One report definition the caller may read, without its SQL.
///
/// # Errors
///
/// A permission error when the caller cannot read the `Report` row, or the
/// database error of the read.
pub(crate) async fn report_definition(
    db: &Db,
    user: &ferris_core::User,
    name: &str,
) -> Result<Value> {
    let doc = load_report(db, user, name).await?;
    Ok(definition_summary(&doc))
}

/// The public half of a `Report` row: what the Desk needs to list the report
/// and paint its filters. `query` and `script` stay on the server.
fn definition_summary(doc: &Value) -> Value {
    Value::from_json(json!({
        "name": doc_str(doc, "name"),
        "report_name": doc_str(doc, "report_name"),
        "ref_doctype": doc_str(doc, "ref_doctype"),
        "module": doc_str(doc, "module"),
        "is_standard": doc_bool(doc, "is_standard"),
        "report_type": doc_str(doc, "report_type"),
        "filters": declared_filter_json(doc),
    }))
}

/// The filters a report publishes: its declarative JSON for a `Script Report`,
/// the SQL placeholders for a `Query Report`.
///
/// Only a `Query Report` has placeholders: a `List Report` stores a JSON
/// definition in `query`, and a Script/Custom report has no `:placeholders`, so
/// scanning their text would invent filters (`:word` inside JSON or Rhai is not
/// one). A Script Report therefore reads `Report.filters`; a row whose stored
/// JSON does not parse publishes an empty list rather than the SQL/script text,
/// and the run path reports the parse error with its entry and field.
fn declared_filter_json(doc: &Value) -> serde_json::Value {
    let report_type = doc_str(doc, "report_type");
    if report_type.eq_ignore_ascii_case("Script Report") {
        return declared_script_filters(doc)
            .ok()
            .and_then(|filters| serde_json::to_value(filters).ok())
            .unwrap_or_else(|| json!([]));
    }
    if !report_type.trim().is_empty() && !report_type.eq_ignore_ascii_case("Query Report") {
        return json!([]);
    }
    serde_json::to_value(declared_filters(&doc_str(doc, "query"))).unwrap_or_else(|_| json!([]))
}

/// The validated declaration stored on a Script Report.
#[allow(clippy::result_large_err)]
fn declared_script_filters(doc: &Value) -> Result<Vec<DeclarativeFilter>> {
    let raw = doc.get("filters").cloned().unwrap_or(Value::Null);
    parse_declarative_filters(&raw)
}

/// Load the `Report` row and authorize the caller on its source `DocType`.
///
/// The returned `ReportEngine` carries the same `Report` permission as its read
/// guard, so a Script Report's `query(sql)` goes through the same check before
/// reaching the database.
#[allow(clippy::result_large_err)]
async fn prepared_report(
    db: &Db,
    user: &ferris_core::User,
    name: &str,
    row_limit: u64,
    timeout: Duration,
) -> Result<(Value, ReportEngine)> {
    let doc = load_report(db, user, name).await?;
    let ref_doctype = doc_str(&doc, "ref_doctype");
    if ref_doctype.trim().is_empty() {
        return Err(Error::Validation(ValidationError::Required(
            "ref_doctype".to_string(),
        )));
    }
    if !check_permission(
        user,
        &Resource::new(ref_doctype.clone(), ""),
        Permission::Report,
    ) {
        return Err(Error::Authz(AuthzError::PermissionDenied {
            action: Permission::Report.as_str().to_string(),
            resource: ref_doctype,
        }));
    }
    Ok((doc, report_engine(db, user, row_limit, timeout)))
}

async fn load_report(db: &Db, user: &ferris_core::User, name: &str) -> Result<Value> {
    let meta = ferris_api::store::effective_meta(db, REPORT).await?;
    let mut ctx = EngineContext::new(REPORT.to_string(), "");
    ctx.meta = meta.as_ref();
    ctx.user = Some(report_service_user());
    let doc = DocumentEngine::new(db.clone()).get(&ctx, name).await?;
    if !report_roles_allow(&doc, user) {
        return Err(Error::Authz(AuthzError::PermissionDenied {
            action: "read".to_string(),
            resource: format!("{REPORT} {name}"),
        }));
    }
    if doc_bool(&doc, "disabled") {
        return Err(Error::Validation(ValidationError::Invalid(format!(
            "report `{name}` is disabled"
        ))));
    }
    Ok(doc)
}

/// Validate the stored definition and map it onto [`QueryReport`].
fn query_report(name: &str, doc: &Value) -> Result<QueryReport> {
    let ref_doctype = doc_str(doc, "ref_doctype");
    if ref_doctype.trim().is_empty() {
        return Err(Error::Validation(ValidationError::Required(
            "ref_doctype".to_string(),
        )));
    }
    let report_type = doc_str(doc, "report_type");
    if !report_type.trim().is_empty() && !report_type.eq_ignore_ascii_case("Query Report") {
        return Err(unsupported(format!(
            "report type `{report_type}` (only Query Report is executed)"
        )));
    }
    if !doc_str(doc, "script").trim().is_empty() {
        return Err(unsupported(
            "a Query Report cannot also carry a `script`; use Script Report",
        ));
    }
    let query = doc_str(doc, "query");
    if query.trim().is_empty() {
        return Err(unsupported("report has no SQL query"));
    }
    Ok(QueryReport {
        name: name.to_string(),
        doctype: ref_doctype,
        // Filters are the query's own placeholders; an undeclared client key is
        // rejected by `ReportEngine::run` rather than smuggled into the binder.
        filters: declared_filters(&query),
        query,
        columns: Vec::new(),
        chart: None,
    })
}

/// The engine's own guard: `Report` on the declared source DocType, evaluated
/// as the same caller the HTTP path authorized.
fn report_engine(
    db: &Db,
    user: &ferris_core::User,
    row_limit: u64,
    timeout: Duration,
) -> ReportEngine {
    let caller = user.clone();
    let guard: Arc<dyn Fn(&str) -> bool + Send + Sync> = Arc::new(move |doctype: &str| {
        check_permission(&caller, &Resource::new(doctype, ""), Permission::Report)
    });
    ReportEngine::with_read_guard(db.clone(), Some(guard)).with_limits(row_limit, timeout)
}

/// Run one saved report according to its `report_type`.
#[allow(clippy::result_large_err)]
async fn run_saved(
    name: &str,
    doc: &Value,
    engine: ReportEngine,
    filters: &Value,
) -> Result<ReportResult> {
    let report_type = doc_str(doc, "report_type");
    if report_type.eq_ignore_ascii_case("Script Report") {
        let ref_doctype = doc_str(doc, "ref_doctype");
        let script = doc_str(doc, "script");
        // Validate before the script runs: the script receives the resolved
        // object (defaults filled, values coerced), never the raw request.
        let declared = declared_script_filters(doc)?;
        let resolved = validate_filter_values(&declared, filters)?;
        return run_script_report(engine, ref_doctype, script, resolved).await;
    }
    let report = query_report(name, doc)?;
    engine.run(&report, filters).await
}

/// Validate the request filters for a saved report without executing it.
///
/// A Query Report is validated by the engine's own binder (declared keys,
/// required placeholders) and a Script Report by its declarative filter
/// contract. The resolved object is what the job stores, so defaults are not
/// re-derived later against a definition that may have changed.
#[allow(clippy::result_large_err)] // the crate-wide taxonomy; boxing would leak
fn validate_saved_filters(db: &Db, name: &str, doc: &Value, filters: &Value) -> Result<Value> {
    if doc_str(doc, "report_type").eq_ignore_ascii_case("Script Report") {
        let declared = declared_script_filters(doc)?;
        return validate_filter_values(&declared, filters);
    }
    let report = query_report(name, doc)?;
    // No read guard: this only resolves and validates the declaration. The
    // authorization decision was already taken by `prepared_report`.
    ReportEngine::new(db.clone()).validate_filters(&report, filters)
}

/// Validate a report, store a queued run and hand it to the host queue.
#[allow(clippy::result_large_err)]
async fn queue_prepared(
    state: &ApiState,
    user: &ferris_core::User,
    name: &str,
    filters: &Value,
    runtime: &PreparedRuntime,
) -> Result<PreparedReport> {
    let (doc, _engine) = prepared_report(
        &state.pool,
        user,
        name,
        MAX_ROW_LIMIT,
        DEFAULT_QUERY_TIMEOUT,
    )
    .await?;
    let resolved = validate_saved_filters(&state.pool, name, &doc, filters)?;

    let Some(queue) = runtime.queue() else {
        return Err(Error::Job(ferris_core::JobError::Failed(
            "prepared reports need a job queue: this process has no worker or scheduler role, \
             or was built without the `jobs` feature"
                .to_string(),
        )));
    };

    let store = PreparedStore::new(state.pool.clone());
    store.init().await?;
    let prepared = store.create(name, &resolved, &user.id).await?;
    let payload = Value::from_json(json!({
        "id": prepared.id,
    }));
    if let Err(error) = queue.enqueue(&JobRequest::new(PREPARED_REPORT_JOB, payload)) {
        // Never leave a `queued` row nobody will run.
        let _ = store.delete(&prepared.id).await;
        return Err(error);
    }
    Ok(prepared)
}

/// The prepared runs the caller may see, newest first.
#[allow(clippy::result_large_err)]
async fn list_prepared(db: &Db, user: &ferris_core::User, limit: usize) -> Result<Vec<Value>> {
    let store = PreparedStore::new(db.clone());
    store.init().await?;
    let visible = store
        .list(limit)
        .await?
        .into_iter()
        .filter(|prepared| is_superuser(user) || prepared.created_by == user.id);
    Ok(visible
        .map(|prepared| prepared_summary(&prepared))
        .collect())
}

/// Load one run and prove the caller may see it.
#[allow(clippy::result_large_err)]
async fn load_prepared(db: &Db, user: &ferris_core::User, id: &str) -> Result<PreparedReport> {
    let store = PreparedStore::new(db.clone());
    store.init().await?;
    let prepared = store.get(id).await?.ok_or_else(|| not_found(id))?;
    if !is_superuser(user) && prepared.created_by != user.id {
        return Err(Error::Authz(AuthzError::PermissionDenied {
            action: "read".to_string(),
            resource: format!("Prepared Report {id}"),
        }));
    }
    Ok(prepared)
}

/// One page of a completed run.
#[allow(clippy::result_large_err)]
async fn page_prepared(
    db: &Db,
    user: &ferris_core::User,
    id: &str,
    page: usize,
) -> Result<PreparedReportPage> {
    let prepared = load_prepared(db, user, id).await?;
    if prepared.status != PreparedReportStatus::Completed {
        return Err(Error::Validation(ValidationError::Invalid(format!(
            "prepared report {id} is not ready (status `{}`)",
            prepared.status.as_str()
        ))));
    }
    if page == 0 {
        return Err(Error::Validation(ValidationError::Invalid(
            "page numbers start at 1".to_string(),
        )));
    }
    // A completed report with no rows has no stored page, but the first page of
    // an empty result is still a valid answer: the Desk renders its columns.
    if prepared.row_count == 0 {
        if page != 1 {
            return Err(Error::Validation(ValidationError::Invalid(format!(
                "prepared report {id} has no page {page}; it is empty"
            ))));
        }
        return Ok(PreparedReportPage {
            page: 1,
            page_size: crate::query::PREPARED_PAGE_SIZE,
            total_rows: 0,
            total_pages: 0,
            columns: prepared.columns.clone(),
            rows: Vec::new(),
        });
    }
    PreparedStore::new(db.clone())
        .page(&prepared, page)
        .await?
        .ok_or_else(|| {
            Error::Validation(ValidationError::Invalid(format!(
                "prepared report {id} has no page {page} (it has {} pages)",
                prepared.total_pages()
            )))
        })
}

/// Cancel or forget a run.
#[allow(clippy::result_large_err)]
async fn cancel_prepared(db: &Db, user: &ferris_core::User, id: &str) -> Result<()> {
    load_prepared(db, user, id).await?;
    if PreparedStore::new(db.clone()).delete(id).await? {
        Ok(())
    } else {
        Err(not_found(id))
    }
}

/// Export the stored pages, never re-running the report.
#[allow(clippy::result_large_err)]
async fn export_prepared(
    db: &Db,
    user: &ferris_core::User,
    id: &str,
    format: ExportFormat,
) -> Result<(Vec<u8>, String)> {
    let prepared = load_prepared(db, user, id).await?;
    if prepared.status != PreparedReportStatus::Completed {
        return Err(Error::Validation(ValidationError::Invalid(format!(
            "prepared report {id} is not ready (status `{}`)",
            prepared.status.as_str()
        ))));
    }
    let store = PreparedStore::new(db.clone());
    let mut rows = Vec::with_capacity(prepared.row_count);
    for page in 1..=prepared.total_pages() {
        let Some(page) = store.page(&prepared, page).await? else {
            break;
        };
        rows.extend(page.rows);
    }
    let result = ReportResult {
        columns: prepared.columns.clone(),
        rows,
    };
    Ok((export_rows(&result, format)?, prepared.report))
}

fn prepared_summary(prepared: &PreparedReport) -> Value {
    Value::from_json(json!({
        "id": prepared.id,
        "report": prepared.report,
        "status": prepared.status.as_str(),
        "progress": prepared.progress(),
        "row_count": prepared.row_count,
        "total_pages": prepared.total_pages(),
        "created_by": prepared.created_by,
        "created_at": prepared.created_at.to_rfc3339(),
        "started_at": prepared.started_at.map(|at| at.to_rfc3339()),
        "finished_at": prepared.finished_at.map(|at| at.to_rfc3339()),
        "error": prepared.error,
    }))
}

/// The detail route adds the stored filters, columns and page size to the
/// summary; it still publishes nothing the caller did not supply or request.
fn prepared_detail(prepared: &PreparedReport) -> Value {
    let mut detail = prepared_summary(prepared)
        .as_object()
        .cloned()
        .unwrap_or_default();
    detail.insert("filters".to_string(), prepared.filters.clone());
    detail.insert(
        "columns".to_string(),
        Value::from_json(json!(prepared.columns)),
    );
    detail.insert(
        "page_size".to_string(),
        Value::from(i64::try_from(crate::query::PREPARED_PAGE_SIZE).unwrap_or(i64::MAX)),
    );
    Value::Object(detail)
}

fn not_found(id: &str) -> Error {
    ferris_core::Error::Document(ferris_core::DocumentError::NotFound {
        doctype: "Prepared Report".to_string(),
        name: id.to_string(),
    })
}

fn parse_export_format(raw: Option<&str>) -> Result<ExportFormat> {
    match raw.unwrap_or("csv").trim().to_ascii_lowercase().as_str() {
        "csv" => Ok(ExportFormat::Csv),
        "tsv" => Ok(ExportFormat::Tsv),
        "md" | "markdown" => Ok(ExportFormat::Markdown),
        "html" => Ok(ExportFormat::Html),
        "json" => Ok(ExportFormat::Json),
        other => Err(Error::Validation(ValidationError::Invalid(format!(
            "unsupported report export format `{other}`; expected csv, tsv, md, html or json"
        )))),
    }
}

fn file_response(bytes: Vec<u8>, name: &str, format: ExportFormat) -> Response {
    let (content_type, extension) = match format {
        ExportFormat::Csv => ("text/csv; charset=utf-8", "csv"),
        ExportFormat::Tsv => ("text/tab-separated-values; charset=utf-8", "tsv"),
        ExportFormat::Markdown => ("text/markdown; charset=utf-8", "md"),
        ExportFormat::Html => ("text/html; charset=utf-8", "html"),
        ExportFormat::Json => ("application/json", "json"),
    };
    let filename = format!("{}.{extension}", sanitize_filename(name));
    let mut response = Response::builder()
        .status(StatusCode::OK)
        .header(header::CONTENT_TYPE, content_type)
        .body(Body::from(bytes))
        .unwrap_or_else(|_| StatusCode::INTERNAL_SERVER_ERROR.into_response());
    if let Ok(value) = HeaderValue::from_str(&format!("attachment; filename=\"{filename}\"")) {
        response
            .headers_mut()
            .insert(header::CONTENT_DISPOSITION, value);
    }
    response
}

/// Answer a report run/export error.
///
/// A value that does not fit the report's declaration is
/// [`ValidationError::InvalidValue`] — the request was well formed but the
/// filter is not acceptable, which is a `422` (the same call with a valid value
/// succeeds). Every other error keeps the router's mapping: a broken definition
/// or a refused statement is a `400`, a missing report a `404`.
fn report_error_response(error: Error) -> Response {
    if matches!(
        &error,
        Error::Validation(ValidationError::InvalidValue { .. })
    ) {
        return (
            StatusCode::UNPROCESSABLE_ENTITY,
            Json(ferris_api::ApiError::new(
                "unprocessable_entity",
                error.to_string(),
            )),
        )
            .into_response();
    }
    ferris_api::router::error_response(error)
}

fn empty_filters() -> Value {
    Value::Object(Default::default())
}

fn unsupported(what: impl std::fmt::Display) -> Error {
    Error::Validation(ValidationError::Invalid(format!(
        "unsupported report: {what}"
    )))
}

fn doc_str(doc: &Value, key: &str) -> String {
    doc.get(key)
        .and_then(Value::as_str)
        .unwrap_or_default()
        .to_string()
}

/// A `Check` column as the engine hands it back: a bool, `1`/`0` or `"1"`/`"0"`.
fn doc_bool(doc: &Value, key: &str) -> bool {
    match doc.get(key) {
        Some(Value::Bool(value)) => *value,
        Some(Value::Number(value)) => value.as_i64().is_some_and(|value| value != 0),
        Some(Value::String(value)) => matches!(
            value.trim().to_ascii_lowercase().as_str(),
            "1" | "true" | "yes"
        ),
        _ => false,
    }
}

/// Keep a report name usable as a file name.
fn sanitize_filename(raw: &str) -> String {
    let mut out = String::with_capacity(raw.len());
    for ch in raw.chars() {
        if ch.is_ascii_alphanumeric() || matches!(ch, '-' | '_' | '.') {
            out.push(ch);
        } else {
            out.push('_');
        }
    }
    if out.is_empty() {
        "report".to_string()
    } else {
        out
    }
}

/// The report feature as a native module.
///
/// Routes are relative to the default `/api` mount; the host applies the same
/// auth and CSRF layers as the generic API and merges the `OpenAPI` fragment.
/// The runtime cell is filled by [`ferris_api::Module::boot`], which is where
/// the composition root hands the module its `QueuePort`.
#[derive(Debug, Default, Clone)]
pub struct ReportModule {
    runtime: PreparedRuntime,
}

impl ReportModule {
    #[must_use]
    pub fn new() -> Self {
        Self::default()
    }

    /// A module with its queue already installed, for hosts (and tests) that
    /// build the runtime themselves instead of calling `boot`.
    #[must_use]
    pub fn with_handles(handles: ServiceHandles) -> Self {
        Self {
            runtime: PreparedRuntime::new(handles),
        }
    }
}

#[async_trait::async_trait]
impl ferris_api::Module for ReportModule {
    fn name(&self) -> &'static str {
        "report"
    }

    async fn boot(&self, ctx: &ferris_api::ServiceContext) -> Result<()> {
        // First installation wins; a second boot on a hot reload keeps the
        // queue the process already produced against.
        let _ = self.runtime.install(ctx.handles.clone());
        // The prepared-report job belongs to this vertical: it registers itself
        // with the host's dispatcher instead of the server knowing its type.
        if let Some(registry) = ctx.handles.job_registry() {
            registry.register(std::sync::Arc::new(crate::job::PreparedReportJob::new(
                ctx.db.clone(),
            )));
        }
        Ok(())
    }

    fn routes(&self) -> axum::Router<ModuleState> {
        axum::Router::new()
            .route("/report", axum::routing::get(list))
            .route("/report/prepared", axum::routing::get(prepared_list))
            .route(
                "/report/prepared/{id}",
                axum::routing::get(prepared_status).delete(prepared_delete),
            )
            .route(
                "/report/prepared/{id}/rows",
                axum::routing::get(prepared_rows),
            )
            .route(
                "/report/prepared/{id}/export",
                axum::routing::get(prepared_export),
            )
            .route("/report/{name}", axum::routing::get(definition))
            .route("/report/{name}/prepare", axum::routing::post(prepare))
            .route("/report/{name}/run", axum::routing::post(run))
            .route("/report/{name}/export", axum::routing::get(export))
            .layer(axum::Extension(self.runtime.clone()))
    }

    fn openapi(&self) -> OpenApiFragment {
        OpenApiFragment {
            paths: vec![
                (
                    "/api/report".to_string(),
                    json!({
                        "get": {
                            "summary": "List the reports the caller may read",
                            "tags": ["report"],
                            "responses": {
                                "200": { "description": "Report definitions and their filters" }
                            }
                        }
                    }),
                ),
                (
                    "/api/report/{name}".to_string(),
                    json!({
                        "get": {
                            "summary": "Read one report definition and its filters",
                            "tags": ["report"],
                            "parameters": [path_param("name")],
                            "responses": {
                                "200": { "description": "Report definition and its filters" }
                            }
                        }
                    }),
                ),
                (
                    "/api/report/{name}/run".to_string(),
                    json!({
                        "post": {
                            "summary": "Run a saved query report",
                            "tags": ["report"],
                            "parameters": [path_param("name")],
                            "requestBody": {
                                "required": false,
                                "content": {
                                    "application/json": {
                                        "schema": { "$ref": "#/components/schemas/Document" }
                                    }
                                }
                            },
                            "responses": {
                                "200": { "description": "Rows and column metadata" }
                            }
                        }
                    }),
                ),
                (
                    "/api/report/{name}/export".to_string(),
                    json!({
                        "get": {
                            "summary": "Export a saved query report",
                            "tags": ["report"],
                            "parameters": [
                                path_param("name"),
                                {
                                    "name": "format",
                                    "in": "query",
                                    "required": false,
                                    "schema": { "type": "string" }
                                },
                                {
                                    "name": "filters",
                                    "in": "query",
                                    "required": false,
                                    "schema": { "type": "string" }
                                }
                            ],
                            "responses": {
                                "200": { "description": "Exported file" }
                            }
                        }
                    }),
                ),
                (
                    "/api/report/{name}/prepare".to_string(),
                    json!({
                        "post": {
                            "summary": "Queue a report and return its prepared id",
                            "tags": ["report"],
                            "parameters": [path_param("name")],
                            "requestBody": {
                                "required": false,
                                "content": {
                                    "application/json": {
                                        "schema": { "$ref": "#/components/schemas/Document" }
                                    }
                                }
                            },
                            "responses": {
                                "201": { "description": "Queued prepared report" }
                            }
                        }
                    }),
                ),
                (
                    "/api/report/prepared".to_string(),
                    json!({
                        "get": {
                            "summary": "List the prepared reports the caller may see",
                            "tags": ["report"],
                            "responses": {
                                "200": { "description": "Prepared report summaries" }
                            }
                        }
                    }),
                ),
                (
                    "/api/report/prepared/{id}".to_string(),
                    json!({
                        "get": {
                            "summary": "Read a prepared report's status and progress",
                            "tags": ["report"],
                            "parameters": [path_param("id")],
                            "responses": {
                                "200": { "description": "Prepared report state" }
                            }
                        },
                        "delete": {
                            "summary": "Cancel a prepared report and forget its rows",
                            "tags": ["report"],
                            "parameters": [path_param("id")],
                            "responses": {
                                "204": { "description": "Cancelled" }
                            }
                        }
                    }),
                ),
                (
                    "/api/report/prepared/{id}/rows".to_string(),
                    json!({
                        "get": {
                            "summary": "Read one page of a prepared report",
                            "tags": ["report"],
                            "parameters": [
                                path_param("id"),
                                {
                                    "name": "page",
                                    "in": "query",
                                    "required": false,
                                    "schema": { "type": "integer", "minimum": 1 }
                                }
                            ],
                            "responses": {
                                "200": { "description": "One page of rows and the column metadata" }
                            }
                        }
                    }),
                ),
                (
                    "/api/report/prepared/{id}/export".to_string(),
                    json!({
                        "get": {
                            "summary": "Download the stored prepared result",
                            "tags": ["report"],
                            "parameters": [
                                path_param("id"),
                                {
                                    "name": "format",
                                    "in": "query",
                                    "required": false,
                                    "schema": { "type": "string" }
                                }
                            ],
                            "responses": {
                                "200": { "description": "Exported file" }
                            }
                        }
                    }),
                ),
            ],
        }
    }
}

fn path_param(name: &str) -> serde_json::Value {
    json!({
        "name": name,
        "in": "path",
        "required": true,
        "schema": { "type": "string" }
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use ferris_core::User;
    use ferris_db::Stmt;
    use ferris_schema::{DoctypeMeta, FieldMeta};
    use serde_json::json;

    const FIXTURE: &str = "Report Fixture";

    fn register_all() {
        ferris_schema::doctypes::register_doctypes();
        ferris_schema::register_doctype(
            DoctypeMeta::new(FIXTURE, "test").field(FieldMeta::data("status").label("Status")),
        );
    }

    fn user(roles: &[&str]) -> User {
        User {
            id: "user-1".to_string(),
            roles: roles.iter().map(|role| (*role).to_string()).collect(),
            ..Default::default()
        }
    }

    fn system() -> User {
        user(&["System Manager"])
    }

    async fn fixture_state() -> (ApiState, String) {
        register_all();
        let state = ApiState::new(ferris_db::memory_db().await.unwrap());
        state
            .pool
            .execute_script(
                "CREATE TABLE report_fixture (name TEXT PRIMARY KEY, status TEXT NOT NULL)",
            )
            .await
            .unwrap();
        for (name, status) in [("a", "open"), ("b", "closed"), ("c", "open")] {
            state
                .pool
                .execute(&Stmt::new(
                    "INSERT INTO report_fixture (name, status) VALUES (?, ?)",
                    vec![Value::string(name), Value::string(status)],
                ))
                .await
                .unwrap();
        }

        let name = create_report(
            &state,
            "SELECT name, status FROM report_fixture \
             WHERE status = :status ORDER BY name",
        )
        .await;
        (state, name)
    }

    /// Store a saved `Report` row with `query` as its SQL.
    async fn create_report(state: &ApiState, query: &str) -> String {
        create_report_of(state, "Query Report", query, "").await
    }

    /// Store a `Report` row of any type; `script` is the Rhai column.
    async fn create_report_of(
        state: &ApiState,
        report_type: &str,
        query: &str,
        script: &str,
    ) -> String {
        create_report_with(state, report_type, query, script, json!([])).await
    }

    /// Store a `Report` row with its declarative `filters` JSON.
    async fn create_report_with(
        state: &ApiState,
        report_type: &str,
        query: &str,
        script: &str,
        filters: serde_json::Value,
    ) -> String {
        let meta = ferris_api::store::effective_meta(&state.pool, REPORT)
            .await
            .unwrap()
            .expect("Report is registered");
        let mut ctx = EngineContext::new(REPORT.to_string(), "");
        ctx.meta = Some(&meta);
        ctx.user = Some(system());
        let doc = DocumentEngine::new(state.pool.clone())
            .create(
                &ctx,
                Value::from_json(json!({
                    "report_name": "Open Items",
                    "ref_doctype": FIXTURE,
                    "report_type": report_type,
                    "query": query,
                    "script": script,
                    "filters": filters,
                })),
            )
            .await
            .expect("Report row");
        doc.get("name")
            .and_then(Value::as_str)
            .unwrap_or_default()
            .to_string()
    }

    /// A Script Report that returns the `status` filter it received. The Rhai
    /// report API keeps calling the filter map `params`.
    const ECHO_STATUS_SCRIPT: &str = r#"#{ columns: ["status"], rows: [[params.status]] }"#;

    fn status_filter() -> serde_json::Value {
        json!([{
            "fieldname": "status",
            "label": "Status",
            "fieldtype": "Select",
            "options": "open\nclosed",
            "default": "open",
            "reqd": true,
        }])
    }

    /// The module's own router with the caller pre-authenticated.
    ///
    /// The host installs the auth layer; here an `Extension` short-circuits
    /// `AuthenticatedUser`'s extractor, so the test exercises the real routes,
    /// extractors and response bodies of `ReportModule`.
    fn app(state: &ApiState, caller: User) -> axum::Router {
        app_with(state, caller, ReportModule::new())
    }

    #[allow(clippy::needless_pass_by_value)] // the host owns the module; tests pass a one-off
    fn app_with(state: &ApiState, caller: User, module: ReportModule) -> axum::Router {
        use ferris_api::Module as _;
        module
            .routes()
            .layer(axum::Extension(AuthenticatedUser(caller)))
            .with_state(ModuleState {
                api: Arc::new(state.clone()),
                auth: ferris_auth::AuthState::new(ferris_auth::SessionConfig::default()),
            })
    }

    /// A queue that records what the module asked to enqueue; the test then
    /// drives the registered job handler with that payload.
    #[derive(Default)]
    struct RecordingQueue {
        requests: std::sync::Mutex<Vec<JobRequest>>,
    }

    impl QueuePort for RecordingQueue {
        fn enqueue(&self, request: &JobRequest) -> Result<()> {
            self.requests
                .lock()
                .unwrap_or_else(std::sync::PoisonError::into_inner)
                .push(request.clone());
            Ok(())
        }
    }

    fn handles_with(queue: Arc<RecordingQueue>) -> ServiceHandles {
        let handles = ServiceHandles::new();
        assert!(handles.install_queue(queue));
        handles
    }

    /// A stored account with the role that may read every report.
    async fn prepared_caller(state: &ApiState) -> User {
        let store = ferris_auth::UserStore::new(state.pool.clone());
        store.init().await.unwrap();
        store
            .create(
                "prepared@example.com",
                "Prepared",
                None,
                ferris_core::UserType::SystemUser,
                "Prepared-Password-1",
                &["System Manager".to_string()],
            )
            .await
            .expect("user row")
            .to_user()
    }

    /// The one job the module enqueued, as the worker would receive it.
    fn queued_payload(queue: &RecordingQueue) -> (String, Value) {
        let request = {
            let requests = queue
                .requests
                .lock()
                .unwrap_or_else(std::sync::PoisonError::into_inner);
            assert_eq!(requests.len(), 1, "{requests:?}");
            requests[0].clone()
        };
        assert_eq!(request.job_type, PREPARED_REPORT_JOB);
        (request.job_type, request.payload)
    }

    async fn http(
        app: axum::Router,
        method: axum::http::Method,
        uri: &str,
        body: Option<serde_json::Value>,
    ) -> (StatusCode, String) {
        use tower::ServiceExt as _;
        let mut request = axum::http::Request::builder().method(method).uri(uri);
        if body.is_some() {
            request = request.header(header::CONTENT_TYPE, "application/json");
        }
        let payload = body.map_or_else(Body::empty, |value| {
            Body::from(serde_json::to_vec(&value).unwrap())
        });
        let response = app
            .oneshot(request.body(payload).expect("request"))
            .await
            .expect("response");
        let status = response.status();
        let bytes = axum::body::to_bytes(response.into_body(), usize::MAX)
            .await
            .expect("body");
        (status, String::from_utf8_lossy(&bytes).to_string())
    }

    #[tokio::test]
    async fn a_query_report_runs_with_a_declared_filter() {
        let (state, name) = fixture_state().await;
        let result = run_report(
            &state.pool,
            &system(),
            &name,
            &Value::from_json(json!({ "status": "open" })),
        )
        .await
        .expect("report runs");

        let columns: Vec<&str> = result
            .columns
            .iter()
            .map(|c| c.fieldname.as_str())
            .collect();
        assert_eq!(columns, vec!["name", "status"]);
        assert_eq!(result.rows.len(), 2, "only the open rows");
        assert_eq!(result.rows[0][0], Value::string("a"));
        assert_eq!(result.rows[1][0], Value::string("c"));
    }

    #[tokio::test]
    async fn an_undeclared_filter_is_a_bad_request() {
        let (state, name) = fixture_state().await;
        let error = run_report(
            &state.pool,
            &system(),
            &name,
            &Value::from_json(json!({ "nope": "x" })),
        )
        .await
        .expect_err("an undeclared filter must not reach the binder");
        assert_eq!(
            ferris_api::router::error_response(error).status(),
            StatusCode::BAD_REQUEST
        );
    }

    #[tokio::test]
    async fn export_writes_the_requested_format() {
        let (state, name) = fixture_state().await;
        let csv = export_report(
            &state.pool,
            &system(),
            &name,
            &Value::from_json(json!({ "status": "open" })),
            ExportFormat::Csv,
        )
        .await
        .expect("CSV export");
        let text = String::from_utf8(csv).unwrap();
        assert!(text.starts_with("name,status"), "{text}");
        assert!(text.contains("a,open"), "{text}");
        assert!(!text.contains("b,closed"), "{text}");

        let response = file_response(b"x".to_vec(), "Open Items", ExportFormat::Csv);
        assert_eq!(
            response.headers()[header::CONTENT_TYPE],
            "text/csv; charset=utf-8"
        );
        assert_eq!(
            response.headers()[header::CONTENT_DISPOSITION],
            "attachment; filename=\"Open_Items.csv\""
        );
    }

    #[tokio::test]
    async fn an_invalid_export_format_is_a_bad_request() {
        let error = parse_export_format(Some("xlsx")).expect_err("xlsx is not supported");
        assert_eq!(
            ferris_api::router::error_response(error).status(),
            StatusCode::BAD_REQUEST
        );
    }

    #[tokio::test]
    async fn a_stored_report_that_mutates_is_refused() {
        let (state, _) = fixture_state().await;
        let name = create_report(&state, "DELETE FROM report_fixture").await;
        let error = run_report(&state.pool, &system(), &name, &Value::Null)
            .await
            .expect_err("a report cannot be a DELETE");
        assert!(error.to_string().contains("read-only"), "{error}");
        assert_eq!(
            ferris_api::router::error_response(error).status(),
            StatusCode::BAD_REQUEST
        );

        let remaining = state
            .pool
            .fetch_all(&Stmt::raw("SELECT name FROM report_fixture"))
            .await
            .expect("rows still there");
        assert_eq!(remaining.len(), 3, "the mutation never ran");
    }

    #[tokio::test]
    async fn a_report_without_read_permission_is_forbidden() {
        let (state, name) = fixture_state().await;
        let error = run_report(
            &state.pool,
            &user(&["Reader"]),
            &name,
            &Value::from_json(json!({ "status": "open" })),
        )
        .await
        .expect_err("a plain user cannot read the Report definition");
        assert!(matches!(&error, Error::Authz(_)), "{error}");
        assert_eq!(
            ferris_api::router::error_response(error).status(),
            StatusCode::FORBIDDEN
        );
    }

    #[tokio::test]
    async fn the_query_path_rejects_a_non_query_type() {
        let doc = Value::from_json(json!({
            "name": "scripted",
            "ref_doctype": FIXTURE,
            "report_type": "Script Report",
            "query": "SELECT 1",
        }));
        let error = query_report("scripted", &doc)
            .expect_err("a Script Report does not go through the query builder");
        assert_eq!(
            ferris_api::router::error_response(error).status(),
            StatusCode::BAD_REQUEST
        );
    }

    #[tokio::test]
    async fn the_available_reports_list_names_the_saved_report() {
        let (state, name) = fixture_state().await;
        let reports = available_reports(&state.pool, &system()).await.unwrap();
        assert!(
            reports
                .iter()
                .any(|report| report.get("name").and_then(Value::as_str) == Some(name.as_str())),
            "{reports:?}"
        );
        assert_eq!(
            reports[0].get("ref_doctype").and_then(Value::as_str),
            Some(FIXTURE)
        );
    }

    /// `Report.disabled` removes the row from the list and refuses the runner,
    /// while `module` and `is_standard` are published with the definition.
    #[tokio::test]
    async fn a_disabled_report_is_hidden_and_refused() {
        let (state, name) = fixture_state().await;
        let meta = ferris_api::store::effective_meta(&state.pool, REPORT)
            .await
            .unwrap()
            .expect("Report is registered");
        let mut ctx = EngineContext::new(REPORT.to_string(), "");
        ctx.meta = Some(&meta);
        ctx.user = Some(system());
        let engine = DocumentEngine::new(state.pool.clone());
        engine
            .update(
                &ctx,
                &name,
                Value::from_json(json!({
                    "disabled": true,
                    "module": "Accounts",
                    "is_standard": true,
                })),
            )
            .await
            .expect("disable the report");

        let listed = available_reports(&state.pool, &system()).await.unwrap();
        assert!(
            !listed
                .iter()
                .any(|report| report.get("name").and_then(Value::as_str) == Some(name.as_str())),
            "a disabled report must not be listed: {listed:?}"
        );
        let error = run_report(&state.pool, &system(), &name, &Value::from_json(json!({})))
            .await
            .expect_err("a disabled report must not run");
        assert_eq!(
            ferris_api::router::error_response(error).status(),
            StatusCode::BAD_REQUEST
        );

        engine
            .update(&ctx, &name, Value::from_json(json!({ "disabled": false })))
            .await
            .expect("re-enable the report");
        let listed = available_reports(&state.pool, &system()).await.unwrap();
        let report = listed
            .iter()
            .find(|report| report.get("name").and_then(Value::as_str) == Some(name.as_str()))
            .expect("the report is listed again");
        assert_eq!(
            report.get("module").and_then(Value::as_str),
            Some("Accounts")
        );
        assert_eq!(
            report.get("is_standard").and_then(Value::as_bool),
            Some(true)
        );
    }

    /// The `filters` array of a published definition.
    fn filters_of(report: &Value) -> &Vec<Value> {
        report
            .get("filters")
            .and_then(Value::as_array)
            .expect("every definition carries a filters array")
    }

    #[tokio::test]
    async fn the_available_reports_list_declares_the_query_filters() {
        let (state, name) = fixture_state().await;
        let reports = available_reports(&state.pool, &system()).await.unwrap();
        let report = reports
            .iter()
            .find(|report| report.get("name").and_then(Value::as_str) == Some(name.as_str()))
            .expect("the fixture report is listed");

        let filters = filters_of(report);
        assert_eq!(filters.len(), 1, "{filters:?}");
        assert_eq!(
            filters[0].get("fieldname").and_then(Value::as_str),
            Some("status")
        );
        assert_eq!(
            filters[0].get("label").and_then(Value::as_str),
            Some("status")
        );
        assert_eq!(
            filters[0].get("fieldtype").and_then(Value::as_str),
            Some("Data")
        );
        assert_eq!(filters[0].get("reqd").and_then(Value::as_bool), Some(false));
        assert!(
            report.get("query").is_none(),
            "the SQL must never be published: {report:?}"
        );
    }

    /// C7: a saved report declares the roles that may open it. A role outside
    /// the list is a `403` even when it holds `Report` on the source DocType;
    /// `System Manager` always sees every report.
    #[tokio::test]
    async fn report_allowed_roles_gate_the_native_endpoints() {
        use ferris_core::permissions::{
            Permission, PermissionEngine, Policy, PolicyStatement, Principal, Resource,
            set_global_engine,
        };

        let (state, name) = fixture_state().await;
        let meta = ferris_api::store::effective_meta(&state.pool, REPORT)
            .await
            .unwrap()
            .expect("Report is registered");
        let mut ctx = EngineContext::new(REPORT.to_string(), "");
        ctx.meta = Some(&meta);
        ctx.user = Some(system());
        DocumentEngine::new(state.pool.clone())
            .update(
                &ctx,
                &name,
                Value::from_json(json!({ "allowed_roles": ["Sales"] })),
            )
            .await
            .expect("store the role list");

        let previous = ferris_core::permissions::global_engine_ref()
            .read()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .clone();
        let mut engine = PermissionEngine::default();
        engine.add_policy(Policy::new(vec![PolicyStatement::allow(
            vec![Principal::role("Sales")],
            vec![Permission::Report],
            vec![
                Resource::new("doctype", FIXTURE),
                Resource::new(FIXTURE, "*"),
            ],
        )]));
        set_global_engine(engine);

        let sales = user(&["Sales"]);
        let support = user(&["Support"]);
        assert!(
            report_definition(&state.pool, &sales, &name).await.is_ok(),
            "Sales is named by the report"
        );
        let denied = report_definition(&state.pool, &support, &name)
            .await
            .expect_err("Support is not named by the report");
        assert!(matches!(denied, Error::Authz(_)), "{denied:?}");
        assert!(
            report_definition(&state.pool, &system(), &name)
                .await
                .is_ok(),
            "System Manager sees every report"
        );

        set_global_engine(previous);
    }

    #[tokio::test]
    async fn one_report_definition_publishes_its_filters_and_not_its_sql() {
        let (state, name) = fixture_state().await;
        let report = report_definition(&state.pool, &system(), &name)
            .await
            .unwrap();

        assert_eq!(
            report.get("name").and_then(Value::as_str),
            Some(name.as_str())
        );
        assert_eq!(
            report.get("report_name").and_then(Value::as_str),
            Some("Open Items")
        );
        assert_eq!(
            report.get("report_type").and_then(Value::as_str),
            Some("Query Report")
        );
        let filters = filters_of(&report);
        assert_eq!(filters.len(), 1, "{filters:?}");
        assert_eq!(
            filters[0].get("fieldname").and_then(Value::as_str),
            Some("status")
        );
        assert!(report.get("query").is_none(), "{report:?}");
        assert!(report.get("script").is_none(), "{report:?}");
    }

    #[tokio::test]
    async fn a_list_report_definition_declares_no_query_filters() {
        let (state, _) = fixture_state().await;
        let name = create_report_of(
            &state,
            "List Report",
            // A List Report keeps its definition as JSON in `query`; the
            // colons in there are JSON punctuation, not placeholders.
            r#"{"version":1,"columns":["name"],"filters":[],"sort":null,"limit":null}"#,
            "",
        )
        .await;
        let report = report_definition(&state.pool, &system(), &name)
            .await
            .unwrap();
        assert!(filters_of(&report).is_empty(), "{report:?}");
    }

    #[tokio::test]
    async fn a_script_report_publishes_its_declared_filters() {
        let (state, _) = fixture_state().await;
        let name = create_report_with(
            &state,
            "Script Report",
            "",
            ECHO_STATUS_SCRIPT,
            status_filter(),
        )
        .await;

        let report = report_definition(&state.pool, &system(), &name)
            .await
            .unwrap();
        assert_eq!(
            report.get("report_type").and_then(Value::as_str),
            Some("Script Report")
        );
        let filters = filters_of(&report);
        assert_eq!(filters.len(), 1, "{filters:?}");
        assert_eq!(
            filters[0].get("fieldname").and_then(Value::as_str),
            Some("status")
        );
        assert_eq!(
            filters[0].get("fieldtype").and_then(Value::as_str),
            Some("Select")
        );
        assert_eq!(
            filters[0].get("options").and_then(Value::as_str),
            Some("open\nclosed")
        );
        assert_eq!(filters[0].get("reqd").and_then(Value::as_bool), Some(true));
        assert_eq!(
            filters[0].get("default").and_then(Value::as_str),
            Some("open")
        );
        assert!(report.get("script").is_none(), "{report:?}");
    }

    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn a_script_report_requires_a_declared_filter() {
        let (state, _) = fixture_state().await;
        let name = create_report_with(
            &state,
            "Script Report",
            "",
            ECHO_STATUS_SCRIPT,
            json!([{
                "fieldname": "status",
                "label": "Status",
                "fieldtype": "Select",
                "options": "open\nclosed",
                "reqd": true,
            }]),
        )
        .await;

        let error = run_report(&state.pool, &system(), &name, &Value::Null)
            .await
            .expect_err("a required filter with no default is refused");
        let text = error.to_string();
        assert!(text.contains("status"), "{text}");
        assert_eq!(
            report_error_response(error).status(),
            StatusCode::UNPROCESSABLE_ENTITY
        );

        let (status, body) = http(
            app(&state, system()),
            axum::http::Method::POST,
            &format!("/report/{}/run", name.replace(' ', "%20")),
            Some(json!({ "filters": {} })),
        )
        .await;
        assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY, "{body}");
        assert!(body.contains("status"), "{body}");
    }

    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn a_script_report_receives_the_validated_filter() {
        let (state, _) = fixture_state().await;
        let name = create_report_with(
            &state,
            "Script Report",
            "",
            ECHO_STATUS_SCRIPT,
            status_filter(),
        )
        .await;

        // A declared default fills the omitted value.
        let result = run_report(&state.pool, &system(), &name, &Value::Null)
            .await
            .expect("the default satisfies the declaration");
        assert_eq!(result.rows[0][0], Value::string("open"));

        // The supplied value reaches the script unchanged.
        let result = run_report(
            &state.pool,
            &system(),
            &name,
            &Value::from_json(json!({ "status": "closed" })),
        )
        .await
        .expect("the filter is valid");
        assert_eq!(result.rows[0][0], Value::string("closed"));

        // A value outside the declared choices never reaches the script.
        let error = run_report(
            &state.pool,
            &system(),
            &name,
            &Value::from_json(json!({ "status": "archived" })),
        )
        .await
        .expect_err("a Select outside its choices is refused");
        assert!(error.to_string().contains("status"), "{error}");
        assert_eq!(
            report_error_response(error).status(),
            StatusCode::UNPROCESSABLE_ENTITY
        );
    }

    #[test]
    fn a_stored_declaration_that_does_not_parse_names_the_entry() {
        let unknown = Value::from_json(json!({
            "filters": [{ "fieldname": "status", "fieldtype": "Wat" }]
        }));
        let error = declared_script_filters(&unknown).expect_err("unknown fieldtype");
        assert!(
            error.to_string().contains("Report.filters[0].fieldtype"),
            "{error}"
        );

        let broken = Value::from_json(json!({ "filters": "[{not json" }));
        let error = declared_script_filters(&broken).expect_err("broken JSON");
        assert!(error.to_string().contains("not valid JSON"), "{error}");
    }

    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn the_http_routes_publish_definitions_and_run_a_script_report() {
        use axum::http::Method;

        let (state, name) = fixture_state().await;
        let scripted = create_report_of(
            &state,
            "Script Report",
            "",
            r#"
            let rows = query(
                "SELECT name, status FROM report_fixture WHERE status = 'open' ORDER BY name"
            );
            #{ columns: ["name", "status"], rows: rows }
            "#,
        )
        .await;

        let (status, body) = http(app(&state, system()), Method::GET, "/report", None).await;
        assert_eq!(status, StatusCode::OK, "{body}");
        assert!(body.contains("\"filters\":[{"), "{body}");
        assert!(body.contains("\"fieldname\":\"status\""), "{body}");
        assert!(!body.contains("SELECT name, status"), "{body}");

        let (status, body) = http(
            app(&state, system()),
            Method::GET,
            &format!("/report/{}", name.replace(' ', "%20")),
            None,
        )
        .await;
        assert_eq!(status, StatusCode::OK, "{body}");
        assert!(body.contains("\"report_type\":\"Query Report\""), "{body}");
        assert!(body.contains("\"fieldname\":\"status\""), "{body}");
        assert!(!body.contains("FROM report_fixture"), "{body}");

        // A Script Report runs now; its rows are the script's answer.
        let (status, body) = http(
            app(&state, system()),
            Method::POST,
            &format!("/report/{}/run", scripted.replace(' ', "%20")),
            Some(json!({ "filters": {} })),
        )
        .await;
        assert_eq!(status, StatusCode::OK, "{body}");
        assert!(body.contains("\"rows\":[[\"a\",\"open\"]"), "{body}");
        assert!(body.contains("[\"c\",\"open\"]"), "{body}");
        assert!(!body.contains("closed"), "{body}");

        // The definition publishes no SQL and no script source.
        let (status, body) = http(
            app(&state, system()),
            Method::GET,
            &format!("/report/{}", scripted.replace(' ', "%20")),
            None,
        )
        .await;
        assert_eq!(status, StatusCode::OK, "{body}");
        assert!(body.contains("\"report_type\":\"Script Report\""), "{body}");
        assert!(body.contains("\"filters\":[]"), "{body}");
        assert!(!body.contains("SELECT name"), "{body}");
        assert!(!body.contains("\"script\":"), "{body}");
    }

    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn a_script_report_abort_is_a_bad_request() {
        let (state, _) = fixture_state().await;
        let name = create_report_of(&state, "Script Report", "", r#"abort("no stock")"#).await;
        let error = run_report(&state.pool, &system(), &name, &Value::Null)
            .await
            .expect_err("abort fails the report");
        assert!(error.to_string().contains("no stock"), "{error}");
        assert_eq!(
            ferris_api::router::error_response(error).status(),
            StatusCode::BAD_REQUEST
        );
    }

    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn a_script_report_mutating_query_never_reaches_the_database() {
        let (state, _) = fixture_state().await;
        let name = create_report_of(
            &state,
            "Script Report",
            "",
            r#"query("DELETE FROM report_fixture")"#,
        )
        .await;
        let error = run_report(&state.pool, &system(), &name, &Value::Null)
            .await
            .expect_err("the engine refuses a mutation");
        assert!(error.to_string().contains("read-only"), "{error}");
        assert_eq!(
            ferris_api::router::error_response(error).status(),
            StatusCode::BAD_REQUEST
        );

        let remaining = state
            .pool
            .fetch_all(&Stmt::raw("SELECT name FROM report_fixture"))
            .await
            .expect("rows still there");
        assert_eq!(remaining.len(), 3, "the mutation never ran");
    }

    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn a_script_report_exports_the_script_rows() {
        let (state, _) = fixture_state().await;
        let name = create_report_of(
            &state,
            "Script Report",
            "",
            r#"
            let rows = query(
                "SELECT name, status FROM report_fixture WHERE status = 'open' ORDER BY name"
            );
            #{ columns: ["name", "status"], rows: rows }
            "#,
        )
        .await;
        let csv = export_report(
            &state.pool,
            &system(),
            &name,
            &Value::Null,
            ExportFormat::Csv,
        )
        .await
        .expect("CSV export");
        let text = String::from_utf8(csv).unwrap();
        assert!(text.starts_with("name,status"), "{text}");
        assert!(text.contains("a,open"), "{text}");
        assert!(!text.contains("b,closed"), "{text}");
    }

    /// The whole prepared pipeline: the route queues a run with the caller's
    /// filters, the job executes it as that caller, and both the status and the
    /// paged rows are served afterwards.
    #[tokio::test]
    async fn a_prepared_report_runs_as_its_requester_and_pages_its_rows() {
        use axum::http::Method;

        let (state, name) = fixture_state().await;
        let caller = prepared_caller(&state).await;
        let queue = Arc::new(RecordingQueue::default());
        let module = ReportModule::with_handles(handles_with(queue.clone()));

        let (status, body) = http(
            app_with(&state, caller.clone(), module),
            Method::POST,
            &format!("/report/{}/prepare", name.replace(' ', "%20")),
            Some(json!({ "filters": { "status": "open" } })),
        )
        .await;
        assert_eq!(status, StatusCode::CREATED, "{body}");
        let queued: serde_json::Value = serde_json::from_str(&body).expect("prepared body");
        assert_eq!(queued["status"], "queued");
        assert_eq!(queued["progress"], 0);
        assert_eq!(queued["created_by"].as_str(), Some(caller.id.as_str()));
        let id = queued["id"].as_str().expect("id").to_string();

        let (job_name, payload) = queued_payload(&queue);
        assert_eq!(job_name, PREPARED_REPORT_JOB);
        assert_eq!(payload.get("id").and_then(Value::as_str), Some(id.as_str()));

        let job = crate::job::PreparedReportJob::new(state.pool.clone());
        job.execute(&id).await.expect("the job runs");

        let (status, body) = http(
            app(&state, caller.clone()),
            Method::GET,
            &format!("/report/prepared/{id}"),
            None,
        )
        .await;
        assert_eq!(status, StatusCode::OK, "{body}");
        let detail: serde_json::Value = serde_json::from_str(&body).expect("status body");
        assert_eq!(detail["status"], "completed");
        assert_eq!(detail["progress"], 100);
        assert_eq!(detail["row_count"], 2);
        assert_eq!(detail["total_pages"], 1);
        assert_eq!(detail["created_by"].as_str(), Some(caller.id.as_str()));

        let (status, body) = http(
            app(&state, caller.clone()),
            Method::GET,
            &format!("/report/prepared/{id}/rows?page=1"),
            None,
        )
        .await;
        assert_eq!(status, StatusCode::OK, "{body}");
        let page: serde_json::Value = serde_json::from_str(&body).expect("page body");
        assert_eq!(page["total_rows"], 2);
        assert_eq!(page["columns"][0]["fieldname"], "name");
        assert_eq!(page["rows"].as_array().map(Vec::len), Some(2));

        let (status, _) = http(
            app(&state, caller.clone()),
            Method::GET,
            &format!("/report/prepared/{id}/rows?page=2"),
            None,
        )
        .await;
        assert_eq!(status, StatusCode::BAD_REQUEST);

        // The stored result exports without re-running the report.
        let (status, body) = http(
            app(&state, caller),
            Method::GET,
            &format!("/report/prepared/{id}/export?format=csv"),
            None,
        )
        .await;
        assert_eq!(status, StatusCode::OK, "{body}");
        assert!(body.starts_with("name,status"), "{body}");
        assert!(body.contains("a,open"), "{body}");
    }

    #[tokio::test]
    async fn a_prepared_report_that_fails_is_stored_as_failed_with_its_error() {
        use axum::http::Method;

        let (state, _) = fixture_state().await;
        let caller = prepared_caller(&state).await;
        let name = create_report(
            &state,
            "SELECT name FROM a_table_that_does_not_exist WHERE status = :status",
        )
        .await;
        let queue = Arc::new(RecordingQueue::default());
        let module = ReportModule::with_handles(handles_with(queue.clone()));

        let (status, body) = http(
            app_with(&state, caller.clone(), module),
            Method::POST,
            &format!("/report/{}/prepare", name.replace(' ', "%20")),
            Some(json!({ "filters": { "status": "open" } })),
        )
        .await;
        assert_eq!(status, StatusCode::CREATED, "{body}");
        let queued: serde_json::Value = serde_json::from_str(&body).expect("prepared body");
        let id = queued["id"].as_str().expect("id").to_string();

        crate::job::PreparedReportJob::new(state.pool.clone())
            .execute(&id)
            .await
            .expect("a failed report is still a completed job");

        let (status, body) = http(
            app(&state, caller),
            Method::GET,
            &format!("/report/prepared/{id}"),
            None,
        )
        .await;
        assert_eq!(status, StatusCode::OK, "{body}");
        let detail: serde_json::Value = serde_json::from_str(&body).expect("status body");
        assert_eq!(detail["status"], "failed");
        assert_eq!(detail["progress"], 100);
        assert_eq!(detail["row_count"], 0);
        assert!(
            detail["error"]
                .as_str()
                .is_some_and(|error| !error.is_empty()),
            "{detail}"
        );
    }

    #[tokio::test]
    async fn preparing_without_the_report_permission_is_forbidden() {
        use axum::http::Method;

        let (state, name) = fixture_state().await;
        let (status, body) = http(
            app(&state, user(&["Reader"])),
            Method::POST,
            &format!("/report/{}/prepare", name.replace(' ', "%20")),
            Some(json!({ "filters": { "status": "open" } })),
        )
        .await;
        assert_eq!(status, StatusCode::FORBIDDEN, "{body}");
    }

    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn preparing_with_a_missing_required_filter_is_unprocessable() {
        use axum::http::Method;

        let (state, _) = fixture_state().await;
        let caller = prepared_caller(&state).await;
        let name = create_report_with(
            &state,
            "Script Report",
            "",
            ECHO_STATUS_SCRIPT,
            json!([{
                "fieldname": "status",
                "label": "Status",
                "fieldtype": "Select",
                "options": "open\nclosed",
                "reqd": true,
            }]),
        )
        .await;

        let (status, body) = http(
            app_with(
                &state,
                caller,
                ReportModule::with_handles(handles_with(Arc::new(RecordingQueue::default()))),
            ),
            Method::POST,
            &format!("/report/{}/prepare", name.replace(' ', "%20")),
            Some(json!({ "filters": {} })),
        )
        .await;
        assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY, "{body}");
        assert!(body.contains("status"), "{body}");
    }

    #[tokio::test]
    async fn deleting_a_prepared_report_cancels_it() {
        use axum::http::Method;

        let (state, name) = fixture_state().await;
        let caller = prepared_caller(&state).await;
        let queue = Arc::new(RecordingQueue::default());
        let module = ReportModule::with_handles(handles_with(queue.clone()));

        let (status, body) = http(
            app_with(&state, caller.clone(), module),
            Method::POST,
            &format!("/report/{}/prepare", name.replace(' ', "%20")),
            Some(json!({ "filters": { "status": "open" } })),
        )
        .await;
        assert_eq!(status, StatusCode::CREATED, "{body}");
        let queued: serde_json::Value = serde_json::from_str(&body).expect("prepared body");
        let id = queued["id"].as_str().expect("id").to_string();

        let (status, _) = http(
            app(&state, caller.clone()),
            Method::DELETE,
            &format!("/report/prepared/{id}"),
            None,
        )
        .await;
        assert_eq!(status, StatusCode::NO_CONTENT);

        let (status, _) = http(
            app(&state, caller),
            Method::GET,
            &format!("/report/prepared/{id}"),
            None,
        )
        .await;
        assert_eq!(status, StatusCode::NOT_FOUND);

        let outcome = crate::job::PreparedReportJob::new(state.pool.clone())
            .execute(&id)
            .await
            .expect("a cancelled run is a no-op");
        assert_eq!(
            outcome.get("cancelled").and_then(Value::as_bool),
            Some(true)
        );
    }

    /// A result wider than one page: 501 rows are stored as 500 + 1 and the
    /// route serves the second page instead of the whole result.
    #[tokio::test]
    async fn a_large_prepared_report_is_served_page_by_page() {
        use axum::http::Method;

        register_all();
        let state = ApiState::new(ferris_db::memory_db().await.unwrap());
        state
            .pool
            .execute_script(
                "CREATE TABLE report_fixture (name TEXT PRIMARY KEY, status TEXT NOT NULL)",
            )
            .await
            .unwrap();
        let values: Vec<String> = (0..501)
            .map(|index| format!("('r{index:03}', 'open')"))
            .collect();
        state
            .pool
            .execute_script(&format!(
                "INSERT INTO report_fixture (name, status) VALUES {}",
                values.join(", ")
            ))
            .await
            .unwrap();
        let name = create_report(
            &state,
            "SELECT name, status FROM report_fixture \
             WHERE status = :status ORDER BY name",
        )
        .await;
        let caller = prepared_caller(&state).await;
        let queue = Arc::new(RecordingQueue::default());
        let module = ReportModule::with_handles(handles_with(queue));

        let (status, body) = http(
            app_with(&state, caller.clone(), module),
            Method::POST,
            &format!("/report/{}/prepare", name.replace(' ', "%20")),
            Some(json!({ "filters": { "status": "open" } })),
        )
        .await;
        assert_eq!(status, StatusCode::CREATED, "{body}");
        let queued: serde_json::Value = serde_json::from_str(&body).expect("prepared body");
        let id = queued["id"].as_str().expect("id").to_string();
        crate::job::PreparedReportJob::new(state.pool.clone())
            .execute(&id)
            .await
            .expect("the job runs");

        let (status, body) = http(
            app(&state, caller.clone()),
            Method::GET,
            &format!("/report/prepared/{id}/rows?page=1"),
            None,
        )
        .await;
        assert_eq!(status, StatusCode::OK, "{body}");
        let page: serde_json::Value = serde_json::from_str(&body).expect("page body");
        assert_eq!(page["total_rows"], 501);
        assert_eq!(page["total_pages"], 2);
        assert_eq!(
            page["rows"].as_array().map(Vec::len),
            Some(crate::query::PREPARED_PAGE_SIZE)
        );

        let (status, body) = http(
            app(&state, caller),
            Method::GET,
            &format!("/report/prepared/{id}/rows?page=2"),
            None,
        )
        .await;
        assert_eq!(status, StatusCode::OK, "{body}");
        let page: serde_json::Value = serde_json::from_str(&body).expect("page body");
        assert_eq!(page["rows"].as_array().map(Vec::len), Some(1));
    }
}
