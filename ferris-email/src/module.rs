//! The email feature as a declarative native module.
//!
//! DocTypes and the Desk workspace used to be registered by
//! `ferris-server::catalog`; they now travel with the crate that owns them. The
//! transport (SMTP accounts, queue and worker) stays in `ferris-server` because
//! it shares the job queue with the rest of the host; this module exposes the
//! authorised HTTP façade and takes the transport through
//! [`crate::http::EmailTransport`].

use axum::Router;
use ferris_api::{Module, ModuleState, OpenApiFragment};
use ferris_core::workspaces::WorkspaceRegistration;

use crate::http;

/// DocTypes, the email workspace and the `/api/email/*` routes.
#[derive(Debug, Default, Clone, Copy)]
pub struct EmailModule;

impl Module for EmailModule {
    fn name(&self) -> &'static str {
        "email"
    }

    fn register_doctypes(&self) {
        crate::doctypes::register_doctypes();
    }

    fn register_workspaces(&self) -> WorkspaceRegistration {
        crate::workspaces::register_workspaces()
    }

    fn routes(&self) -> Router<ModuleState> {
        http::router()
    }

    fn openapi(&self) -> OpenApiFragment {
        OpenApiFragment {
            paths: http::openapi_paths(),
        }
    }
}
