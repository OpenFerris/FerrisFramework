//! App lifecycle hooks: the reserved `app-install`, `app-migrate` and
//! `app-uninstall` ids of `handle-request`.
//!
//! Installing an app is more than copying its component: it may need to seed
//! rows or run a migration that only makes sense at that moment. A new
//! required world export would make every existing component
//! fail to instantiate (as the Virtual `DocType` bridge documents), so the hooks
//! ride on the export every app already provides. The host sends a synthetic
//! `POST /<id>` with the app name and the versions around the transition; an
//! app that does not implement the id answers `404` (or the typed `not-found`)
//! and the host continues as if it declared no hook.
//!
//! The hooks run once per CLI command, never on a request path. The caller
//! decides what a failure means: install and migrate fail visibly, uninstall is
//! best effort.

use serde_json::json;

use ferris_auth::User;

use super::instance::Plugin;
use crate::error::{PluginErrorKind, Result as FResult, WasmError};
use crate::{Request, Response};

/// The reserved `route-id` the host uses after copying an app's world at
/// install time.
pub const APP_INSTALL_ROUTE_ID: &str = "app-install";

/// The reserved `route-id` the host uses from `ferris migrate` /
/// `ferris site migrate`.
pub const APP_MIGRATE_ROUTE_ID: &str = "app-migrate";

/// The reserved `route-id` the host uses before removing an app.
pub const APP_UNINSTALL_ROUTE_ID: &str = "app-uninstall";

/// One lifecycle moment the host can ask an app to handle.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum LifecycleHook {
    /// The app was just copied into a site (or the global catalogue).
    Install,
    /// A migration command ran against the app's database.
    Migrate,
    /// The app is about to be removed; best effort.
    Uninstall,
}

impl LifecycleHook {
    /// Every hook, in lifecycle order.
    pub const ALL: [Self; 3] = [Self::Install, Self::Migrate, Self::Uninstall];

    /// The reserved `route-id` the guest receives.
    #[must_use]
    pub const fn route_id(self) -> &'static str {
        match self {
            Self::Install => APP_INSTALL_ROUTE_ID,
            Self::Migrate => APP_MIGRATE_ROUTE_ID,
            Self::Uninstall => APP_UNINSTALL_ROUTE_ID,
        }
    }

    /// The human token used in messages (`install`, `migrate`, `uninstall`).
    #[must_use]
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Install => "install",
            Self::Migrate => "migrate",
            Self::Uninstall => "uninstall",
        }
    }
}

/// Build the synthetic request the guest receives.
///
/// `from_version`/`to_version` are the versions around the transition; `None`
/// becomes JSON `null`, never an empty string, so a guest can tell "unknown"
/// from a real version.
#[must_use]
pub fn lifecycle_request(
    hook: LifecycleHook,
    app: &str,
    from_version: Option<&str>,
    to_version: Option<&str>,
) -> Request {
    let body = json!({
        "app": app,
        "from_version": from_version,
        "to_version": to_version,
    })
    .to_string()
    .into_bytes();
    Request {
        method: "POST".to_string(),
        path: format!("/{}", hook.route_id()),
        query: String::new(),
        headers: vec![("content-type".to_string(), "application/json".to_string())],
        body,
        client_identity: None,
    }
}

impl Plugin {
    /// Ask the app to run one lifecycle hook.
    ///
    /// `Ok(None)` means the app does not implement the id: it answered `404` or
    /// the typed `not-found`, which the contract defines as "no hook". Any other
    /// answer — including a `3xx` or a `5xx` — is returned so the caller can
    /// decide whether to fail the command.
    ///
    /// # Errors
    ///
    /// Returns the guest's typed error, [`WasmError::Timeout`] when the
    /// lifecycle budget expired, or [`WasmError::Trap`] when the hook failed
    /// for a reason other than "not implemented".
    pub async fn lifecycle_hook(
        &self,
        hook: LifecycleHook,
        app: &str,
        from_version: Option<&str>,
        to_version: Option<&str>,
        user: Option<User>,
    ) -> FResult<Option<Response>> {
        let request = lifecycle_request(hook, app, from_version, to_version);
        match self
            .handle_request_with_wait_owned(
                hook.route_id(),
                request,
                user,
                None,
                crate::budget::CallKind::Lifecycle,
            )
            .await
        {
            Ok(response) if response.status == 404 => Ok(None),
            Ok(response) => Ok(Some(response)),
            Err(WasmError::PluginError {
                kind: PluginErrorKind::NotFound,
                ..
            }) => Ok(None),
            Err(error) => Err(error),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// One request per hook, under the documented reserved id, carrying the app
    /// and both versions. `null` is distinct from `""`.
    #[test]
    fn the_envelope_names_the_hook_and_the_versions() {
        for (hook, id) in [
            (LifecycleHook::Install, "app-install"),
            (LifecycleHook::Migrate, "app-migrate"),
            (LifecycleHook::Uninstall, "app-uninstall"),
        ] {
            assert_eq!(hook.route_id(), id);
            let request = lifecycle_request(hook, "mi-app", Some("0.1.0"), Some("0.2.0"));
            assert_eq!(request.method, "POST");
            assert_eq!(request.path, format!("/{id}"));
            assert_eq!(
                request.headers,
                vec![("content-type".to_string(), "application/json".to_string())]
            );
            let body: serde_json::Value =
                serde_json::from_slice(&request.body).expect("valid JSON");
            assert_eq!(body["app"], "mi-app");
            assert_eq!(body["from_version"], "0.1.0");
            assert_eq!(body["to_version"], "0.2.0");
        }

        let request = lifecycle_request(LifecycleHook::Install, "mi-app", None, Some("1.0.0"));
        let body: serde_json::Value = serde_json::from_slice(&request.body).expect("valid JSON");
        assert!(body["from_version"].is_null(), "{body}");
        assert_eq!(body["to_version"], "1.0.0");
    }
}
