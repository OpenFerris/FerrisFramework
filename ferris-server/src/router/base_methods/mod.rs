//! Framework base methods reachable from `/api/method` and `data::call-method`.
//!
//! The WIT `data` interface deliberately stays small: an app reaches print,
//! email, collaboration, search, workspaces, reports, import/export and form
//! tours through the **same method chain** that already backs `/api/method` and app
//! overrides. This module registers those framework bases once at boot; an app
//! that wants to replace one declares it with `overrides` and reaches this
//! implementation with `data::call-method`.
//!
//! Every handler runs as the **ambient user** set by the router: it never reads
//! a user id from its params, and every document operation goes through the
//! engine or the same store the HTTP surface uses. That keeps one permission
//! decision per capability instead of a second, weaker copy here.

use std::sync::{Arc, OnceLock};

use async_trait::async_trait;
use ferris_api::{ApiState, MethodHandler, MethodRegistry, Module, ModuleOrder, ServiceContext};
use ferris_core::{AuthzError, Error, Result, User, ValidationError, Value};
use serde::Serialize;
use serde::de::DeserializeOwned;

mod collab;
mod data;
#[cfg(feature = "email")]
mod email;
#[cfg(feature = "report")]
mod report;
mod search;
mod tour;
mod workspace;

/// Global search, bounded by `limit` and the install-wide cap.
pub const SEARCH_METHOD: &str = "search.query";
/// The pages the caller may see.
pub const WORKSPACE_LIST_METHOD: &str = "workspace.list";
/// One visible page by name.
pub const WORKSPACE_GET_METHOD: &str = "workspace.get";
/// Filtered document export.
pub const DATA_EXPORT_METHOD: &str = "data.export";
/// Batch document import.
pub const DATA_IMPORT_METHOD: &str = "data.import";
/// One document's version history.
pub const DATA_VERSIONS_METHOD: &str = "data.versions";
/// Restore one document snapshot through the engine.
pub const DATA_RESTORE_METHOD: &str = "data.restore";
/// One document's activity timeline.
pub const DATA_ACTIVITY_METHOD: &str = "data.activity";
/// The guided tours declared for a DocType.
pub const TOUR_LIST_METHOD: &str = "tour.list";
/// Add a comment or a reply.
pub const COLLAB_COMMENT_METHOD: &str = "collab.comment";
/// Read a document's comment thread.
pub const COLLAB_COMMENTS_METHOD: &str = "collab.comments";
/// Grant another user access to a document.
pub const COLLAB_SHARE_METHOD: &str = "collab.share";
/// Assign a document to a user.
pub const COLLAB_ASSIGN_METHOD: &str = "collab.assign";
/// List, attach or detach a stored file.
pub const COLLAB_ATTACHMENTS_METHOD: &str = "collab.attachments";
/// Queue one outbound message through the shared email hub.
#[cfg(feature = "email")]
pub const EMAIL_SEND_METHOD: &str = "email.send";
/// The saved reports the caller may read.
#[cfg(feature = "report")]
pub const REPORT_LIST_METHOD: &str = "report.list";
/// Run one saved report through the shared report engine.
#[cfg(feature = "report")]
pub const REPORT_RUN_METHOD: &str = "report.run";

/// The server-side base methods, as one native module.
///
/// It contributes no routes or DocTypes: its only job is the method chain. The
/// API state is captured in [`Module::boot`] (the composition root's pool), so
/// [`Module::register_methods`] can register handlers that reach the same
/// database as every HTTP handler.
#[derive(Default)]
pub struct FrameworkMethodsModule {
    api: Arc<OnceLock<ApiState>>,
}

#[async_trait]
impl Module for FrameworkMethodsModule {
    fn name(&self) -> &'static str {
        "framework-methods"
    }

    fn order(&self) -> ModuleOrder {
        ModuleOrder::Core
    }

    // `Module::boot` is async by contract; this module has no background task.
    #[allow(clippy::unused_async_trait_impl)]
    async fn boot(&self, ctx: &ServiceContext) -> Result<()> {
        let state = ApiState::new(ctx.db.clone()).with_features(ctx.features.clone());
        if self.api.set(state).is_err() {
            tracing::warn!("framework methods: boot ran twice; keeping the first API state");
        }
        Ok(())
    }

    fn register_methods(&self, methods: &MethodRegistry) {
        let Some(api) = self.api.get().cloned() else {
            tracing::warn!("framework methods: methods requested before boot; not registering");
            return;
        };
        install(methods, &api);
    }
}

/// Register every base method (`print.*` is registered by [`ferris_print`]).
pub fn install(methods: &MethodRegistry, api: &ApiState) {
    install_core(methods, api);
    #[cfg(feature = "email")]
    install_email(methods, api);
}

/// Register the methods that only need the API state.
pub(crate) fn install_core(methods: &MethodRegistry, api: &ApiState) {
    register(methods, SEARCH_METHOD, search::handler(api));
    register(methods, WORKSPACE_LIST_METHOD, workspace::list_handler(api));
    register(methods, WORKSPACE_GET_METHOD, workspace::get_handler(api));
    register(methods, DATA_EXPORT_METHOD, data::export_handler(api));
    register(methods, DATA_IMPORT_METHOD, data::import_handler(api));
    register(methods, DATA_VERSIONS_METHOD, data::versions_handler(api));
    register(methods, DATA_RESTORE_METHOD, data::restore_handler(api));
    register(methods, DATA_ACTIVITY_METHOD, data::activity_handler(api));
    register(methods, TOUR_LIST_METHOD, tour::handler(api));
    register(methods, COLLAB_COMMENT_METHOD, collab::comment_handler(api));
    register(
        methods,
        COLLAB_COMMENTS_METHOD,
        collab::comments_handler(api),
    );
    register(methods, COLLAB_SHARE_METHOD, collab::share_handler(api));
    register(methods, COLLAB_ASSIGN_METHOD, collab::assign_handler(api));
    register(
        methods,
        COLLAB_ATTACHMENTS_METHOD,
        collab::attachments_handler(api),
    );
    #[cfg(feature = "report")]
    register(methods, REPORT_LIST_METHOD, report::list_handler(api));
    #[cfg(feature = "report")]
    register(methods, REPORT_RUN_METHOD, report::run_handler(api));
}

#[cfg(feature = "email")]
pub(crate) fn install_email(methods: &MethodRegistry, api: &ApiState) {
    register(methods, EMAIL_SEND_METHOD, email::handler(api));
}

fn register(methods: &MethodRegistry, name: &str, handler: Arc<dyn MethodHandler>) {
    if methods.register_base(name, handler).is_err() {
        tracing::warn!(method = name, "framework methods: base already registered");
    }
}

fn from_params<T: DeserializeOwned>(params: &Value, method: &str) -> Result<T> {
    serde_json::from_value(params.to_json()).map_err(|error| {
        Error::Validation(ValidationError::Invalid(format!(
            "invalid {method} params: {error}"
        )))
    })
}

fn to_value<T: Serialize>(value: &T) -> Result<Value> {
    serde_json::to_value(value)
        .map(Value::from_json)
        .map_err(Into::into)
}

fn current_user(method: &str) -> Result<User> {
    ferris_document::current_user().ok_or_else(|| {
        Error::Authz(AuthzError::PermissionDenied {
            action: method.to_string(),
            resource: "method".to_string(),
        })
    })
}

fn invalid(message: impl Into<String>) -> Error {
    Error::Validation(ValidationError::Invalid(message.into()))
}

#[cfg(test)]
mod tests;
