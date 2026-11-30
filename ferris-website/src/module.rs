//! The CMS/public-site feature as a native module.
//!
//! The `Website` `DocTypes` and the CMS workspace travel with this crate; the
//! page and form routes are the host's catch-all (they also serve the Desk SPA
//! shell and need server-only state), so this module contributes declarations
//! and no `/api` routes. The registry still owns the presence of the feature.

use ferris_api::Module;
use ferris_core::workspaces::WorkspaceRegistration;

/// `Website` DocTypes and the CMS workspace.
#[derive(Debug, Default, Clone, Copy)]
pub struct WebsiteModule;

impl Module for WebsiteModule {
    fn name(&self) -> &'static str {
        "website"
    }

    fn register_doctypes(&self) {
        crate::doctypes::register_doctypes();
    }

    fn register_workspaces(&self) -> WorkspaceRegistration {
        crate::workspaces::register_workspaces()
    }
}
