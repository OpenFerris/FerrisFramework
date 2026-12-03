//! Operational endpoints that replace the stored snapshot DocTypes.
//!
//! `System Health Report` and `Database Storage Usage By Tables` were written
//! into tables nothing read (and the health one wrote a row every five minutes
//! with no retention). The same data is now computed on demand and served
//! under the guarded API:
//!
//! * `GET /api/system/health` — a `SELECT 1` probe plus the running version.
//! * `GET /api/system/storage` — per-table rows and sizes, dialect-specific.
//!
//! Prepared reports are not mirrored here: they live in the report module's own
//! tables and are served by its `/api/report/prepared/*` routes.
//!
//! They are mounted with the rest of the API, so they require a session.

use axum::Json;
use axum::extract::State;
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};

use crate::router::AppState;

/// `GET /api/system/health` — the live probe, not a stored snapshot.
pub(super) async fn health(State(state): State<AppState>) -> Json<serde_json::Value> {
    Json(crate::observability::health_snapshot(&state.api.pool).await)
}

/// `GET /api/system/storage` — per-table row counts and sizes.
pub(super) async fn storage(State(state): State<AppState>) -> Response {
    match crate::observability::storage_snapshot(&state.api.pool).await {
        Ok(tables) => {
            let rows: Vec<serde_json::Value> = tables
                .into_iter()
                .map(|table| {
                    serde_json::json!({
                        "name": table.name,
                        "rows": table.rows,
                        "size_mb": table.size_mb,
                    })
                })
                .collect();
            Json(rows).into_response()
        }
        Err(error) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(serde_json::json!({ "error": error.to_string() })),
        )
            .into_response(),
    }
}
