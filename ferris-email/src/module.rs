//! The email feature as a declarative native module.
//!
//! `DocTypes` and the Desk workspace travel with the crate that owns them. The
//! module also owns the runtime: `boot` builds the hub from the host's
//! configuration, database and installed [`ferris_core::ports::JobRuntime`],
//! publishes it with [`crate::install_hub`] and starts the inbound IMAP
//! pollers. The job worker that drains the queue stays in `ferris-server`
//! because it owns the `WorkerPool`.

use std::sync::Mutex;

use axum::Router;
use ferris_api::{Module, ModuleState, OpenApiFragment, ServiceContext};
use ferris_core::workspaces::WorkspaceRegistration;

use crate::http;

/// The inbound pollers this process started. Owned by the module so the
/// process-wide hub can stay installed while shutdown stops the tasks.
static POLLERS: Mutex<Option<crate::ImapPollers>> = Mutex::new(None);

/// `DocTypes`, the email workspace and the `/api/email/*` routes.
#[derive(Debug, Default, Clone, Copy)]
pub struct EmailModule;

#[async_trait::async_trait]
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

    async fn boot(&self, ctx: &ServiceContext) -> ferris_core::Result<()> {
        if !ctx.config.features.email {
            return Ok(());
        }
        let Some(runtime) = ctx.handles.jobs() else {
            tracing::info!(
                "email: no job runtime installed; the hub and inbound pollers stay down"
            );
            return Ok(());
        };
        let hub =
            std::sync::Arc::new(crate::build_hub(&ctx.config, ctx.db.clone(), runtime).await?);
        if !crate::install_hub(hub) {
            tracing::info!("email: a hub is already installed; keeping the first one");
            return Ok(());
        }
        let pollers = crate::start_imap_pollers(&ctx.config, &ctx.db);
        let mut slot = POLLERS
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        *slot = Some(pollers);
        drop(slot);
        Ok(())
    }

    async fn shutdown(&self, _ctx: &ServiceContext) {
        let mut slot = POLLERS
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        if slot.take().is_some() {
            tracing::info!("email: inbound IMAP pollers stopped");
        }
    }
}
