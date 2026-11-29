//! The authenticated `/api/website` surface: submission portal, form preview
//! and the CMS route inventory.
//!
//! Every route here is mounted inside the API role, so `require_auth_or_device`
//! has already resolved a caller before a handler runs, and the writes carry
//! `require_csrf` (mounted by `build.rs`, the same layer the email surface
//! uses). No submission read or write reuses the public `allow_anonymous`
//! path: only the form *definition* is read as site configuration.
//!
//! Authorization is two-layered on purpose:
//!
//! * the **owner** rule lives in `ferris-website::website::portal_form`, which
//!   re-checks `owner = caller` and the form flags (`show_list`, `allow_edit`);
//! * the **engine** rule is [`ferris_api::DocStore`] running under the real
//!   user, so the target `DocType`'s permissions and `User Permission`
//!   narrowing still decide.
//!
//! Preview and the route inventory are administrator surfaces. The framework
//! has no `Website Manager` role, so the role that owns the Website `DocTypes`
//! (`System Manager`, or `Administrator`) is the one that may inspect a form's
//! unpublished configuration.

// The handlers are thin but their futures are large (the document engine, the
// metadata read and axum's extractors); `Error` is the crate-wide type and
// boxing it would leak into every caller.
#![allow(clippy::large_futures, clippy::result_large_err)]

use axum::{
    Json,
    extract::{Path, State},
    response::{IntoResponse, Response},
    routing::get,
};
use ferris_auth::middleware::AuthenticatedUser;
use ferris_core::permissions::SYSTEM_MANAGER_ROLE;
use ferris_core::{AuthzError, Error, User, Value};
use ferris_website::website::{
    WebForm, delete_submission, get_submission, list_submissions, load_form, route_inventory,
    update_submission,
};

use super::state::AppState;

/// The roles that may preview a form or inspect the route inventory.
const ADMIN_ROLES: [&str; 2] = [SYSTEM_MANAGER_ROLE, "Administrator"];

/// The `/api/website` route table.
pub(super) fn api_routes() -> axum::Router<AppState> {
    axum::Router::new()
        .route("/api/website/forms/{name}/submissions", get(list))
        .route(
            "/api/website/forms/{name}/submissions/{doc}",
            get(get_one).put(update).delete(delete),
        )
        // Any signed-in caller needs the resolved configuration to use the
        // portal (flags and target DocType); the administrative preview stays
        // behind `require_admin` below.
        .route("/api/website/forms/{name}", get(configuration))
        .route("/api/website/forms/{name}/preview", get(preview))
        .route("/api/website/routes", get(routes))
}

async fn list(
    State(state): State<AppState>,
    AuthenticatedUser(user): AuthenticatedUser,
    Path(name): Path<String>,
) -> Response {
    match load_form(&state.api.pool, &name).await {
        Ok(form) => match list_submissions(&state.api.pool, &user, &form).await {
            Ok(rows) => Json(Value::Array(rows)).into_response(),
            Err(error) => failure(error),
        },
        Err(error) => failure(error),
    }
}

async fn get_one(
    State(state): State<AppState>,
    AuthenticatedUser(user): AuthenticatedUser,
    Path((name, document)): Path<(String, String)>,
) -> Response {
    match load_form(&state.api.pool, &name).await {
        Ok(form) => match get_submission(&state.api.pool, &user, &form, &document).await {
            Ok(value) => Json(value).into_response(),
            Err(error) => failure(error),
        },
        Err(error) => failure(error),
    }
}

async fn update(
    State(state): State<AppState>,
    AuthenticatedUser(user): AuthenticatedUser,
    Path((name, document)): Path<(String, String)>,
    Json(patch): Json<Value>,
) -> Response {
    match load_form(&state.api.pool, &name).await {
        Ok(form) => {
            match update_submission(&state.api.pool, &user, &form, &document, &patch).await {
                Ok(value) => Json(value).into_response(),
                Err(error) => failure(error),
            }
        }
        Err(error) => failure(error),
    }
}

async fn delete(
    State(state): State<AppState>,
    AuthenticatedUser(user): AuthenticatedUser,
    Path((name, document)): Path<(String, String)>,
) -> Response {
    match load_form(&state.api.pool, &name).await {
        Ok(form) => match delete_submission(&state.api.pool, &user, &form, &document).await {
            Ok(()) => axum::http::StatusCode::NO_CONTENT.into_response(),
            Err(error) => failure(error),
        },
        Err(error) => failure(error),
    }
}

/// `GET /api/website/forms/{name}`: the resolved configuration of a form.
///
/// This is the portal's read: a signed-in submitter needs the target `DocType`
/// and the flags (`allow_edit`, `show_list`, `route`) to use the surface, but
/// must not reach the administrator-only preview or the route inventory. The
/// payload is exactly the resolved configuration — never a stored document, a
/// secret or another caller's submission — and `load_form` is the same reader
/// the public page uses.
async fn configuration(
    State(state): State<AppState>,
    AuthenticatedUser(_user): AuthenticatedUser,
    Path(name): Path<String>,
) -> Response {
    match load_form(&state.api.pool, &name).await {
        Ok(form) => Json(form_configuration(&form)).into_response(),
        Err(error) => failure(error),
    }
}

/// `GET /api/website/forms/{name}/preview`: what this form would publish now.
///
/// The payload is the resolved configuration, not a rendered page: the Desk
/// needs to know which inputs and flags the server will apply. Unsupported
/// uploads and a missing target field are visible as warnings instead of
/// appearing as a render bug later.
async fn preview(
    State(state): State<AppState>,
    AuthenticatedUser(user): AuthenticatedUser,
    Path(name): Path<String>,
) -> Response {
    if let Err(error) = require_admin(&user, "preview") {
        return failure(error);
    }
    match load_form(&state.api.pool, &name).await {
        Ok(form) => Json(form_configuration(&form)).into_response(),
        Err(error) => failure(error),
    }
}

/// The one resolved-configuration payload shared by the portal read and the
/// administrator preview.
///
/// It contains the form's public route and flags, the target `DocType` and the
/// effective inputs. Nothing administrative (the route inventory, stored rows,
/// owners) belongs here, so both callers can consume the same projection.
fn form_configuration(form: &WebForm) -> serde_json::Value {
    let fields: Vec<serde_json::Value> = form
        .fields
        .iter()
        .map(|field| {
            serde_json::json!({
                "fieldname": field.fieldname.as_str(),
                "label": field.label.as_str(),
                "fieldtype": field.fieldtype.as_str(),
                "reqd": field.reqd,
                "options": &field.options,
                "supported": field.is_supported(),
            })
        })
        .collect();
    let unsupported: Vec<&str> = form
        .fields
        .iter()
        .filter(|field| !field.is_supported())
        .map(|field| field.fieldname.as_str())
        .collect();
    serde_json::json!({
        "name": form.name.as_str(),
        "route": form.route.as_str(),
        "doctype": form.doctype.as_str(),
        "published": form.published,
        "fields_source": if form.declared_fields.is_empty() { "metadata" } else { "declared" },
        "fields": fields,
        "unsupported": unsupported,
        "require_login": form.require_login,
        "allow_guest": form.allow_guest,
        "allow_multiple": form.allow_multiple,
        "allow_edit": form.allow_edit,
        "show_list": form.show_list,
        "success_url": form.success_redirect(),
    })
}

/// `GET /api/website/routes`: every stored CMS route and its collisions.
async fn routes(
    State(state): State<AppState>,
    AuthenticatedUser(user): AuthenticatedUser,
) -> Response {
    if let Err(error) = require_admin(&user, "routes") {
        return failure(error);
    }
    match route_inventory(&state.api.pool).await {
        Ok(inventory) => Json(inventory).into_response(),
        Err(error) => failure(error),
    }
}

fn require_admin(user: &User, action: &str) -> Result<(), Error> {
    if ADMIN_ROLES.iter().any(|role| user.has_role(role)) {
        return Ok(());
    }
    Err(Error::Authz(AuthzError::PermissionDenied {
        action: action.to_string(),
        resource: "Website".to_string(),
    }))
}

fn failure(error: Error) -> Response {
    ferris_api::router::error_response(error)
}
