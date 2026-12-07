//! A **read-only** System Console for `System Manager`/`Administrator`.
//!
//! `Client Script`/`Server Script` are not executed: the CSP forbids
//! `unsafe-eval` and `/api/method` is a registry of Rust handlers, not dynamic
//! code. The Desk still needs a way to inspect the database, so this surface
//! wraps the same safe runner saved reports use (`ferris_report::ReportEngine`)
//! instead of opening a raw SQL channel:
//!
//! * `GET /api/console/methods` — the registered `/api/method/<name>` handlers,
//!   so a console can discover the Rust API that *is* available;
//! * `POST /api/console/query` — one `SELECT`/`WITH` statement, run through
//!   `ReportEngine::run` (read-only validation, row cap, deadline).
//!
//! # Security decisions
//!
//! * **Role is the authority.** The engine is built with
//!   `ReportEngine::new` (trusted, `read_guard = None`) because every caller has
//!   already passed the `System Manager`/`Administrator` check below. There is
//!   no per-DocType read guard: these roles can already read the whole instance,
//!   so a guard naming `Console` would be theatre. Do not reuse this engine
//!   outside this module.
//! * **Read-only by construction.** `ReportEngine::run` calls
//!   `validate_read_only`, which refuses anything that is not a single
//!   `SELECT`/`WITH` statement and masks literals/comments before looking for
//!   mutation or DDL keywords. This module does not re-implement or relax it.
//! * **No shell, no script.** The handler never evaluates JavaScript or Python;
//!   it hands a string to the SQL runner and serialises its rows.
//! * **Bounded input and work.** The SQL is capped at 100 KiB, the row cap at
//!   10 000 and each execution has a wall-clock deadline. A per-user sliding
//!   window (10 queries/minute) keeps one session from parking the executor.
//!
//! # Trust boundary
//!
//! The engine's read-only lexer is not a table-level sandbox: a `SELECT` that
//! names any table can read it. That is deliberate and matches the saved-report
//! runner; the role check, not the SQL scanner, is what keeps this surface
//! administrators-only.

// The handler futures are large (axum extractors + the engine); `Response` is
// the crate-wide error shape and boxing it would leak into every caller. The
// limiter holds its lock across the window bookkeeping on purpose, which the
// nursery lint misreads as an early-drop opportunity.
#![allow(
    clippy::large_futures,
    clippy::result_large_err,
    clippy::significant_drop_tightening
)]

use std::collections::{HashMap, VecDeque};
use std::sync::Mutex;
use std::time::{Duration, Instant};

use axum::body::Bytes;
use axum::extract::State;
use axum::http::{HeaderValue, StatusCode, header};
use axum::response::{IntoResponse, Response};
use axum::{Json, routing::get, routing::post};
use ferris_auth::middleware::AuthenticatedUser;
use ferris_core::permissions::SYSTEM_MANAGER_ROLE;
use ferris_core::{User, Value};
use ferris_report::{QueryReport, ReportEngine, ReportResult};

use super::state::AppState;

/// The roles the console answers to. `Administrator` is a role here for the
/// same reason the Role Permissions Builder accepts it: the account that can
/// already restructure the engine must not be locked out of reading it.
const ADMIN_ROLES: [&str; 2] = [SYSTEM_MANAGER_ROLE, "Administrator"];

/// Source `DocType` for the synthetic report. The engine refuses an empty one,
/// and the value never leaves this module.
const CONSOLE_DOCTYPE: &str = "Console";

/// SQL larger than this is rejected before the engine sees it.
const MAX_SQL_BYTES: usize = 100_000;

/// Rows one console query may materialise. The engine caps at 50 000; the
/// console asks for less because an interactive table does not need more.
const MAX_ROWS: u64 = 10_000;

/// Wall-clock budget for one execution.
///
/// The engine parks one helper thread until this deadline, so the per-user rate
/// limit is also what bounds how many such threads one caller can create.
const QUERY_TIMEOUT: Duration = Duration::from_secs(15);

/// Sliding window and budget for interactive console queries.
const WINDOW: Duration = Duration::from_secs(60);
const MAX_QUERIES: usize = 10;

/// `GET /api/console/methods` and `POST /api/console/query`.
///
/// The caller mounts this inside the authenticated API router and applies the
/// shared CSRF layer there (`require_csrf` exempts the `GET` by method, as it
/// does everywhere else).
pub(super) fn routes() -> axum::Router<AppState> {
    axum::Router::new()
        .route("/api/console/methods", get(methods))
        .route("/api/console/metrics", get(metrics))
        .route("/api/console/query", post(query))
}

/// Per-user fixed-window limiter.
///
/// `parking_lot` is optional in this crate, so this uses `std::sync::Mutex` and
/// recovers a poisoned lock instead of panicking on a request path.
// `pub(crate)` is the real ceiling: `state::AppState` names this type in a
// `pub(crate)` field, and the module itself is private to `router`.
#[allow(clippy::redundant_pub_crate)]
pub(crate) struct ConsoleRateLimiter {
    hits: Mutex<HashMap<String, VecDeque<Instant>>>,
}

impl ConsoleRateLimiter {
    #[must_use]
    pub(crate) fn new() -> Self {
        Self {
            hits: Mutex::new(HashMap::new()),
        }
    }

    /// Record a hit for `key` when fewer than [`MAX_QUERIES`] remain in the
    /// window. Returns `false` without recording when the caller is over
    /// budget, so a refused request does not extend its own window.
    fn allow(&self, key: &str) -> bool {
        let mut hits = match self.hits.lock() {
            Ok(guard) => guard,
            Err(poisoned) => poisoned.into_inner(),
        };
        let now = Instant::now();
        let entries = hits.entry(key.to_string()).or_default();
        while entries
            .front()
            .is_some_and(|at| now.duration_since(*at) >= WINDOW)
        {
            entries.pop_front();
        }
        if entries.len() >= MAX_QUERIES {
            return false;
        }
        entries.push_back(now);
        true
    }
}

impl Default for ConsoleRateLimiter {
    fn default() -> Self {
        Self::new()
    }
}

/// `GET /api/console/methods` — the Rust handlers registered under
/// `/api/method/*`.
pub(super) async fn methods(
    State(state): State<AppState>,
    AuthenticatedUser(user): AuthenticatedUser,
) -> Response {
    if let Err(refusal) = authorize(&user) {
        return refusal;
    }
    Json(serde_json::json!({ "methods": state.api.methods.names() })).into_response()
}

/// `GET /api/console/metrics` — the plugin runtime snapshot.
///
/// Read-only and role-gated like the rest of the console. The body is the
/// per-app counters/gauges plus the durable event-outbox counts; it never
/// enters a guest and never runs SQL. A build without the plugin host answers
/// an empty snapshot, so the endpoint's shape is stable across the feature
/// matrix.
pub(super) async fn metrics(
    State(state): State<AppState>,
    AuthenticatedUser(user): AuthenticatedUser,
) -> Response {
    if let Err(refusal) = authorize(&user) {
        return refusal;
    }
    #[cfg(feature = "wasm")]
    {
        let snapshot = match &state.plugins {
            Some(plugins) => plugins.metrics_snapshot().await,
            None => Ok(ferris_wasm::MetricsSnapshot::default()),
        };
        match snapshot {
            Ok(mut snapshot) => {
                if let Some(process_apps) = &state.process_apps {
                    snapshot.process = process_apps
                        .metrics()
                        .into_iter()
                        .map(|(app, metrics)| ferris_wasm::ProcessAppMetrics {
                            app: app.to_string(),
                            rss_bytes: metrics.rss_bytes,
                            cpu_user_ms: metrics.cpu_user_ms,
                            cpu_system_ms: metrics.cpu_system_ms,
                        })
                        .collect();
                }
                Json(snapshot).into_response()
            }
            Err(cause) => error(
                StatusCode::INTERNAL_SERVER_ERROR,
                format!("metrics snapshot unavailable: {cause}"),
            ),
        }
    }
    #[cfg(not(feature = "wasm"))]
    {
        let _ = state;
        Json(serde_json::json!({
            "apps": [],
            "process": [],
            "totals": {
                "apps": 0, "calls": 0, "errors": 0, "timeouts": 0, "traps": 0,
                "pool_size": 0, "in_flight": 0, "memory_bytes": 0
            },
            "outbox": {
                "apps": [], "pending": 0, "delivering": 0, "delivered": 0,
                "dead": 0, "failed": 0, "enqueued": 0, "delivered_by_process": 0,
                "retried": 0, "died": 0, "enqueue_failures": 0
            }
        }))
        .into_response()
    }
}

/// `POST /api/console/query` — run one read-only statement.
pub(super) async fn query(
    State(state): State<AppState>,
    AuthenticatedUser(user): AuthenticatedUser,
    body: Bytes,
) -> Response {
    // Authorise before parsing the body: a lesser role learns nothing about
    // the request shape.
    if let Err(refusal) = authorize(&user) {
        return refusal;
    }
    let Some((sql, limit)) = parse_body(&body) else {
        return error(
            StatusCode::BAD_REQUEST,
            "request body must be a JSON object with a string `sql` and an optional numeric `limit`",
        );
    };
    if let Err(refusal) = validate_sql(&sql) {
        return refusal;
    }
    if !state.console_limiter.allow(&user.id) {
        return too_many();
    }
    run(&state, &sql, limit).await
}

/// The role gate. `System Manager` or `Administrator`, nothing else.
fn authorize(user: &User) -> Result<(), Response> {
    if user.has_any_role(&ADMIN_ROLES) {
        return Ok(());
    }
    Err(error(
        StatusCode::FORBIDDEN,
        format!("`{SYSTEM_MANAGER_ROLE}` or `Administrator` is required to use the System Console"),
    ))
}

/// Read `(sql, limit)` out of the JSON body.
///
/// Returns `None` for a non-object body, a missing/non-string `sql`, or a
/// `limit` that is present but not an unsigned integer, so the handler answers
/// one clear `400`. The row cap is clamped here, never trusted.
fn parse_body(body: &[u8]) -> Option<(String, u64)> {
    let payload: serde_json::Value = serde_json::from_slice(body).ok()?;
    let sql = payload.get("sql")?.as_str()?;
    let limit = match payload.get("limit") {
        None | Some(serde_json::Value::Null) => MAX_ROWS,
        Some(value) => value.as_u64()?,
    };
    Some((sql.to_string(), limit.clamp(1, MAX_ROWS)))
}

/// Cheap request-level checks that run before the engine.
///
/// Statement count, mutation/DDL keywords, literals and comments are the
/// engine's `validate_read_only`; duplicating them here would create a second
/// rule to keep in sync. This only refuses the two things the runner cannot
/// say better: an empty statement and an oversized body.
fn validate_sql(sql: &str) -> Result<(), Response> {
    if sql.trim().is_empty() {
        return Err(error(StatusCode::BAD_REQUEST, "`sql` must not be empty"));
    }
    if sql.len() > MAX_SQL_BYTES {
        return Err(error(
            StatusCode::BAD_REQUEST,
            format!("`sql` exceeds the {MAX_SQL_BYTES}-byte limit"),
        ));
    }
    Ok(())
}

/// Execute `sql` through the trusted report runner.
async fn run(state: &AppState, sql: &str, limit: u64) -> Response {
    let report = QueryReport {
        name: CONSOLE_DOCTYPE.to_string(),
        doctype: CONSOLE_DOCTYPE.to_string(),
        query: sql.to_string(),
        columns: Vec::new(),
        filters: Vec::new(),
        chart: None,
    };
    let engine = ReportEngine::new(state.api.pool.clone()).with_limits(limit, QUERY_TIMEOUT);
    // `Value::Null` is the engine's "no filters" form; the synthetic report
    // declares none, so an undeclared key cannot be smuggled in.
    match engine.run(&report, &Value::Null).await {
        Ok(result) => Json(payload(&result)).into_response(),
        // Validation (400) and the generic 5xx mapping stay the Core
        // taxonomy's decision; a database error never leaks SQL to the caller.
        Err(error) => ferris_api::router::error_response(error),
    }
}

/// The stable wire shape: columns, rows, total and whether the row cap cut the
/// result. The engine fails instead of truncating, so `truncated` is `false`
/// whenever a result is returned; it is published so the Desk does not have to
/// infer the contract from the runner's errors.
fn payload(result: &ReportResult) -> serde_json::Value {
    let columns: Vec<serde_json::Value> = result
        .columns
        .iter()
        .map(|column| {
            serde_json::json!({
                "fieldname": column.fieldname,
                "label": column.label,
                "fieldtype": column.fieldtype,
            })
        })
        .collect();
    serde_json::json!({
        "columns": columns,
        "rows": &result.rows,
        "total": result.total(),
        "truncated": false,
    })
}

fn error(status: StatusCode, message: impl Into<String>) -> Response {
    (status, Json(serde_json::json!({ "error": message.into() }))).into_response()
}

fn too_many() -> Response {
    let mut response = error(
        StatusCode::TOO_MANY_REQUESTS,
        "console query limit reached; try again in a minute",
    );
    response
        .headers_mut()
        .insert(header::RETRY_AFTER, HeaderValue::from_static("60"));
    response
}

#[cfg(test)]
mod tests {
    use super::*;
    use axum::Router;
    use axum::body::Body;
    use axum::http::{Method, Request};
    use ferris_api::{ApiState, OAuthState, SessionHandlers};
    use ferris_auth::{AuthState, OAuthManager, SessionConfig};
    use ferris_core::I18n;
    use ferris_db::Stmt;
    use std::sync::Arc;
    use tower::ServiceExt as _;

    async fn test_state() -> AppState {
        let pool = ferris_db::memory_db().await.expect("in-memory db");
        let session = SessionHandlers::without_store(SessionConfig::default(), pool.clone());
        let api = ApiState::new(pool.clone());
        let scripts = Arc::new(super::super::scripts::ScriptCatalog::new(
            pool,
            api.methods.clone(),
        ));
        AppState {
            #[cfg(feature = "web")]
            desk: None,
            api: Arc::new(api),
            scripts,
            auth: AuthState::new(SessionConfig::default()),
            oauth: OAuthState::new(OAuthManager::default(), session.clone()),
            session,
            #[cfg(feature = "wasm")]
            pubsub: crate::sse::PubsubBus::new(),
            api_log_base_origin: None,
            #[cfg(feature = "wasm")]
            plugins: None,
            process_apps: None,
            i18n: I18n::default(),
            console_limiter: Arc::new(ConsoleRateLimiter::new()),
        }
    }

    fn user(roles: &[&str]) -> User {
        User {
            id: "console-user".to_string(),
            roles: roles.iter().map(|role| (*role).to_string()).collect(),
            ..Default::default()
        }
    }

    fn app(state: &AppState, caller: User) -> Router {
        routes()
            // The host applies `require_auth`; here the resolved caller is
            // injected so the test exercises the real handlers and extractors.
            .layer(axum::Extension(AuthenticatedUser(caller)))
            .with_state(state.clone())
    }

    async fn call(
        app: Router,
        method: Method,
        uri: &str,
        body: Option<&str>,
    ) -> (StatusCode, String) {
        let mut request = Request::builder().method(method).uri(uri);
        if body.is_some() {
            request = request.header(header::CONTENT_TYPE, "application/json");
        }
        let payload = body.map_or_else(Body::empty, |text| Body::from(text.to_string()));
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

    async fn fixture() -> AppState {
        let state = test_state().await;
        state
            .api
            .pool
            .execute_script(
                "CREATE TABLE console_fixture (name TEXT PRIMARY KEY, status TEXT NOT NULL)",
            )
            .await
            .expect("fixture table");
        for (name, status) in [("a", "open"), ("b", "closed")] {
            state
                .api
                .pool
                .execute(&Stmt::new(
                    "INSERT INTO console_fixture (name, status) VALUES (?, ?)",
                    vec![Value::string(name), Value::string(status)],
                ))
                .await
                .expect("fixture row");
        }
        state
    }

    #[tokio::test]
    async fn a_lesser_role_is_forbidden_on_both_routes() {
        let state = fixture().await;
        let caller = user(&["Reader"]);

        let (status, body) = call(
            app(&state, caller.clone()),
            Method::GET,
            "/api/console/methods",
            None,
        )
        .await;
        assert_eq!(status, StatusCode::FORBIDDEN, "{body}");

        let (status, body) = call(
            app(&state, caller),
            Method::POST,
            "/api/console/query",
            Some(r#"{"sql":"SELECT 1"}"#),
        )
        .await;
        assert_eq!(status, StatusCode::FORBIDDEN, "{body}");
        assert!(
            !body.contains("SELECT"),
            "no request echo for a denied caller"
        );
    }

    #[tokio::test]
    async fn metrics_requires_an_admin_role_and_returns_the_snapshot() {
        let state = fixture().await;
        let (status, _) = call(
            app(&state, user(&["Reader"])),
            Method::GET,
            "/api/console/metrics",
            None,
        )
        .await;
        assert_eq!(status, StatusCode::FORBIDDEN);

        let (status, body) = call(
            app(&state, user(&["System Manager"])),
            Method::GET,
            "/api/console/metrics",
            None,
        )
        .await;
        assert_eq!(status, StatusCode::OK, "{body}");
        let snapshot: serde_json::Value = serde_json::from_str(&body).expect("snapshot JSON");
        assert!(snapshot["apps"].is_array(), "{body}");
        assert!(snapshot["totals"]["calls"].is_u64(), "{body}");
        assert!(snapshot["outbox"]["pending"].is_u64(), "{body}");
    }

    #[tokio::test]
    async fn an_empty_query_is_a_bad_request() {
        let state = fixture().await;
        let (status, body) = call(
            app(&state, user(&["System Manager"])),
            Method::POST,
            "/api/console/query",
            Some(r#"{"sql":"   "}"#),
        )
        .await;
        assert_eq!(status, StatusCode::BAD_REQUEST, "{body}");
        assert!(body.contains("must not be empty"), "{body}");
    }

    #[tokio::test]
    async fn an_oversized_query_is_a_bad_request() {
        let state = fixture().await;
        let sql = format!("SELECT '{}'", "x".repeat(MAX_SQL_BYTES));
        let body = serde_json::json!({ "sql": sql }).to_string();
        let (status, body) = call(
            app(&state, user(&["System Manager"])),
            Method::POST,
            "/api/console/query",
            Some(&body),
        )
        .await;
        assert_eq!(status, StatusCode::BAD_REQUEST, "{body}");
        assert!(body.contains("byte limit"), "{body}");
    }

    #[tokio::test]
    async fn a_mutation_is_refused_before_it_runs() {
        let state = fixture().await;
        let (status, body) = call(
            app(&state, user(&["System Manager"])),
            Method::POST,
            "/api/console/query",
            Some(r#"{"sql":"DELETE FROM console_fixture"}"#),
        )
        .await;
        assert_eq!(status, StatusCode::BAD_REQUEST, "{body}");
        assert!(body.contains("read-only"), "{body}");

        let remaining = state
            .api
            .pool
            .fetch_all(&Stmt::raw("SELECT name FROM console_fixture"))
            .await
            .expect("rows still there");
        assert_eq!(remaining.len(), 2, "the mutation never ran");
    }

    #[tokio::test]
    async fn multiple_statements_are_refused() {
        let state = fixture().await;
        let (status, body) = call(
            app(&state, user(&["System Manager"])),
            Method::POST,
            "/api/console/query",
            Some(r#"{"sql":"SELECT 1; DELETE FROM console_fixture"}"#),
        )
        .await;
        assert_eq!(status, StatusCode::BAD_REQUEST, "{body}");
        assert!(body.contains("single SQL statement"), "{body}");
    }

    #[tokio::test]
    async fn a_select_returns_columns_rows_and_total() {
        let state = fixture().await;
        let (status, body) = call(
            app(&state, user(&["Administrator"])),
            Method::POST,
            "/api/console/query",
            Some(r#"{"sql":"SELECT name, status FROM console_fixture ORDER BY name","limit":50}"#),
        )
        .await;
        assert_eq!(status, StatusCode::OK, "{body}");
        assert!(body.contains(r#""fieldname":"name""#), "{body}");
        assert!(body.contains(r#""total":2"#), "{body}");
        assert!(body.contains(r#""truncated":false"#), "{body}");
        assert!(body.contains(r#""a""#), "{body}");
        assert!(body.contains(r#""closed""#), "{body}");
    }

    #[tokio::test]
    async fn the_methods_route_lists_the_registered_handlers() {
        let state = test_state().await;
        let (status, body) = call(
            app(&state, user(&["System Manager"])),
            Method::GET,
            "/api/console/methods",
            None,
        )
        .await;
        assert_eq!(status, StatusCode::OK, "{body}");
        assert!(body.contains(r#""methods":"#), "{body}");
    }

    #[test]
    fn the_rate_limiter_caps_one_user_and_leaves_others_alone() {
        let limiter = ConsoleRateLimiter::new();
        for _ in 0..MAX_QUERIES {
            assert!(limiter.allow("alice"));
        }
        assert!(!limiter.allow("alice"), "the budget is spent");
        assert!(limiter.allow("bob"), "a different user has its own budget");
    }

    #[test]
    fn the_body_limit_is_clamped_to_the_console_cap() {
        let (_, limit) = parse_body(br#"{"sql":"SELECT 1","limit":999999}"#).expect("body");
        assert_eq!(limit, MAX_ROWS);
        let (_, limit) = parse_body(br#"{"sql":"SELECT 1"}"#).expect("body");
        assert_eq!(limit, MAX_ROWS);
        assert!(parse_body(br#"{"sql":"SELECT 1","limit":-1}"#).is_none());
        assert!(parse_body(br#"{"sql":1}"#).is_none());
    }
}
