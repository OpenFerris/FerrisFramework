//! The script feature as a native module descriptor.
//!
//! The Rhai engine is pure computation; the host owns the `Server Script`
//! catalogue, the document-event hooks and the `script.<name>` methods because
//! they need the database, the policy engine and the host's async runtime.
//! This module declares the feature in the registry and exposes no HTTP routes
//! of its own.

use ferris_api::Module;

/// The Server Script / Script Report feature.
#[derive(Debug, Default, Clone, Copy)]
pub struct ScriptModule;

impl Module for ScriptModule {
    fn name(&self) -> &'static str {
        "script"
    }
}
