//! The jobs feature as a native module descriptor.
//!
//! The queue and the workers are host services: `ferris-server` owns the
//! configuration, the Redis/database fallback and the role switches, and shares
//! the queue with the email worker, the scheduler and the integrations
//! handlers. The module makes the feature part of the one registry without
//! claiming an HTTP route; its `boot`/`shutdown` stay no-ops because starting a
//! worker needs the host's composed `ServerSettings`.

use ferris_api::Module;

/// The background-jobs feature.
#[derive(Debug, Default, Clone, Copy)]
pub struct JobsModule;

impl Module for JobsModule {
    fn name(&self) -> &'static str {
        "jobs"
    }
}
