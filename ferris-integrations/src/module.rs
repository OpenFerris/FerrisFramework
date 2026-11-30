//! The integrations feature as a declarative native module.
//!
//! The DocTypes and the Integrations workspace are owned by this crate; the
//! runtime (webhook dispatch, automation, connectors) is installed by
//! `ferris-server`, which owns the shared job queue and the mailer port.
//!
//! Integrations have no HTTP route table: their surface is the document-event
//! hooks the host installs. `routes()` and `openapi()` are therefore explicitly
//! empty, which is the honest projection of a module that contributes metadata
//! and background work only.

use axum::Router;
use ferris_api::{Module, ModuleState, OpenApiFragment};
use ferris_core::workspaces::WorkspaceRegistration;

/// DocTypes and the integrations workspace.
#[derive(Debug, Default, Clone, Copy)]
pub struct IntegrationsModule;

impl Module for IntegrationsModule {
    fn name(&self) -> &'static str {
        "integrations"
    }

    fn register_doctypes(&self) {
        crate::doctypes::register_doctypes();
    }

    fn register_workspaces(&self) -> WorkspaceRegistration {
        crate::workspaces::register_workspaces()
    }

    fn routes(&self) -> Router<ModuleState> {
        Router::new()
    }

    fn openapi(&self) -> OpenApiFragment {
        OpenApiFragment::default()
    }
}
