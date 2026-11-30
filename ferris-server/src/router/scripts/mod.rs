//! **Server Script**: Rhai scripts stored as documents and run by the server.
//!
//! Two surfaces share one catalogue:
//!
//! * a `DocType Event` row runs on a document lifecycle point of its
//!   `reference_doctype` (`Before Insert`, `After Save`, …). The hook is
//!   installed for every registered `DocType` and every supported point; it
//!   reads the catalogue on each event, so disabling or deleting a row takes
//!   effect without a restart.
//! * an `API` row is declared as the method `script.<script_name>`, callable
//!   through `/api/method/script.<script_name>` like any other registered
//!   method. `declare` replaces the owner's entry, so a reload does not grow
//!   the method chain.
//!
//! The catalogue is loaded in **system context** (`allow_anonymous`): reading
//! the `Server Script` rows must not depend on the caller who happened to
//! trigger the event. Authoring stays restricted to `System Manager` by the
//! `DocType` permission. A script therefore runs with administrator authority
//! over the document fields it is given; it has no database, network,
//! filesystem or runtime access (see `ferris-script`).
//!
//! A `Server Script` save/delete reloads the catalogue through a hook with a
//! high priority. The hook only reads; it never writes a document, so the
//! reload cannot re-enter itself.

mod catalog;
mod hook;
mod method;
#[cfg(test)]
mod tests;

use std::sync::Arc;

use axum::{
    Json,
    extract::State,
    response::{IntoResponse, Response},
};
use ferris_auth::middleware::AuthenticatedUser;
use ferris_core::hooks::{HookPoint, HookRegistry};
use serde_json::json;

use super::state::AppState;

pub use catalog::ScriptCatalog;

/// The `DocType` holding server-side scripts.
pub const SERVER_SCRIPT: &str = "Server Script";
/// The `DocType` holding browser scripts served by [`client_scripts`].
pub const CLIENT_SCRIPT: &str = "Client Script";

/// Owner tag of the per-event hooks, so re-installing replaces instead of
/// stacking a second copy on every boot or catalogue reload.
const HOOK_TAG: &str = "ferris-server-script";
/// Owner tag of the one hook that reloads the catalogue after a change.
const RELOAD_TAG: &str = "ferris-server-script-reload";
/// Owner tag of the authoring-time Rhai syntax check.
const VALIDATE_TAG: &str = "ferris-server-script-validate";

/// `Server Script.event_type` labels and the engine point each one means.
///
/// `After Delete` maps to `OnTrash`, the first of the two post-delete points.
/// The engine now emits `AfterDelete` after it, but keeping the script on
/// `OnTrash` preserves the timing existing scripts were written against; a Rust
/// or WASM hook that needs the last position listens to `AfterDelete`.
pub const EVENT_POINTS: [(&str, HookPoint); 10] = [
    ("Before Insert", HookPoint::BeforeInsert),
    ("After Insert", HookPoint::AfterInsert),
    ("Before Save", HookPoint::BeforeSave),
    ("After Save", HookPoint::AfterSave),
    ("Before Submit", HookPoint::BeforeSubmit),
    ("After Submit", HookPoint::OnSubmit),
    ("Before Cancel", HookPoint::BeforeCancel),
    ("After Cancel", HookPoint::OnCancel),
    ("Before Delete", HookPoint::BeforeDelete),
    ("After Delete", HookPoint::OnTrash),
];

/// Frappe treats "Before Save"/"After Save" as surrounding **every** write,
/// including a create; this engine has distinct insert points instead. Running
/// the save scripts at the insert point as well keeps the common label honest
/// without changing the engine's controller order.
const SAVE_ON_INSERT: [(&str, HookPoint); 2] = [
    ("Before Save", HookPoint::BeforeInsert),
    ("After Save", HookPoint::AfterInsert),
];

/// Register (or replace) every hook the catalogue needs.
///
/// Idempotent: `replace_global` keys on `(tag, doctype, point)`. Called at boot
/// and after every catalogue reload, so a `DocType` registered after boot still
/// gets its hooks.
pub fn install(catalog: &Arc<ScriptCatalog>) {
    for doctype in ferris_schema::list_doctypes() {
        for (event, point) in EVENT_POINTS {
            HookRegistry::replace_global(
                HOOK_TAG,
                doctype.clone(),
                point,
                hook::event_hook(Arc::clone(catalog), event),
                0,
                None,
            );
        }
        // Same script, also around a create. The tag includes the event so the
        // extra entry does not replace the "Before Insert"/"After Insert" one
        // at the same point.
        for (event, point) in SAVE_ON_INSERT {
            let tag = format!("{HOOK_TAG}:{event}:insert");
            HookRegistry::replace_global(
                &tag,
                doctype.clone(),
                point,
                hook::event_hook(Arc::clone(catalog), event),
                0,
                None,
            );
        }
    }
    // Reject a syntax error when the administrator saves the script, not on
    // the next document write or report run. `Report` only validates a row
    // that actually claims to be a Script Report.
    for doctype in [SERVER_SCRIPT, "Report"] {
        for point in [HookPoint::BeforeInsert, HookPoint::BeforeSave] {
            HookRegistry::replace_global(
                VALIDATE_TAG,
                doctype.to_string(),
                point,
                hook::validate_hook(Arc::clone(catalog)),
                500,
                None,
            );
        }
    }
    // Run before a user's own `After Save` script on `Server Script`, so a
    // failing user script cannot leave the catalogue stale. `AfterInsert` is
    // the point a create emits (the engine does not emit `AfterSave` on insert).
    for point in [
        HookPoint::AfterInsert,
        HookPoint::AfterSave,
        HookPoint::OnTrash,
    ] {
        HookRegistry::replace_global(
            RELOAD_TAG,
            SERVER_SCRIPT.to_string(),
            point,
            hook::reload_hook(Arc::clone(catalog)),
            1_000,
            None,
        );
    }
}

/// `GET /api/scripts/client/{doctype}` — the enabled browser scripts.
///
/// Read-only and authenticated. The server never executes a `Client Script`:
/// it only hands the source to the Desk, which loads it in the browser.
pub fn api_routes() -> axum::Router<AppState> {
    axum::Router::new().route(
        "/api/scripts/client/{doctype}",
        axum::routing::get(client_scripts),
    )
}

async fn client_scripts(
    State(state): State<AppState>,
    _user: AuthenticatedUser,
    axum::extract::Path(doctype): axum::extract::Path<String>,
) -> Response {
    match state.scripts.client_scripts(&doctype).await {
        Ok(scripts) => {
            let scripts: Vec<serde_json::Value> = scripts
                .iter()
                .map(|script| json!({ "name": script.name, "script": script.script }))
                .collect();
            Json(json!({ "scripts": scripts })).into_response()
        }
        Err(error) => ferris_api::router::error_response(error),
    }
}
