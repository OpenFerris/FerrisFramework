//! The scheduler feature as a native module descriptor.
//!
//! The cron engine runs inside the host process and shares the default job
//! queue, the pool and the `System Settings.enable_scheduler` switch with the
//! worker. Starting it belongs to `ferris-server`, so the module carries the
//! feature in the registry and no HTTP routes.

use ferris_api::Module;

/// The cron-scheduler feature.
#[derive(Debug, Default, Clone, Copy)]
pub struct SchedulerModule;

impl Module for SchedulerModule {
    fn name(&self) -> &'static str {
        "scheduler"
    }
}
