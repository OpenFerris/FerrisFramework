//! The metrics snapshot: per-app counters and gauges plus the event outbox.
//!
//! [`PluginStore::metrics_snapshot`] is the one read model the System Console
//! serves. It never touches the guest: the counters are atomics the call path
//! already updated, the gauges come from the live pools, and the outbox is the
//! durable table the drainer writes. A database failure degrades the outbox
//! section to zero instead of failing the whole report.

use anyhow::Result;
use tracing::debug;

use super::registry::PluginStore;
use crate::metrics::MetricsSnapshot;

impl PluginStore {
    /// A point-in-time view of the plugin runtime.
    ///
    /// # Errors
    ///
    /// This is infallible today; the `Result` keeps the call site honest if a
    /// future section (say, a durable counter table) can fail.
    pub async fn metrics_snapshot(&self) -> Result<MetricsSnapshot> {
        // `0` means "unbounded": the metrics surface must not report a quota
        // the runtime does not enforce.
        let config = self.runtime.config();
        let max_memory_bytes = if config.sandboxed {
            u64::try_from(config.max_memory_bytes).unwrap_or(u64::MAX)
        } else {
            0
        };
        let mut apps = Vec::new();
        for pool in self.plugins() {
            apps.push(pool.metrics_snapshot(max_memory_bytes));
        }
        // The outbox is the durable half of observability. A database hiccup
        // must not blank the runtime counters, so it degrades to the default
        // (all zero) and says so at debug.
        let outbox = match self.event_outbox_snapshot().await {
            Ok(snapshot) => snapshot,
            Err(error) => {
                debug!(%error, "event outbox snapshot unavailable; reporting zeroes");
                crate::store::EventOutboxSnapshot::default()
            }
        };
        Ok(MetricsSnapshot::new(apps, outbox))
    }
}
