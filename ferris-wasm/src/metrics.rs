//! Per-app runtime metrics for the plugin host.
//!
//! The host already records each guest call as a trace, but an operator needs
//! counters and gauges per **app and export**: how many calls ran, how long
//! they took, how much time was spent waiting for the instance lock, how many
//! failed, timed out or trapped, and how much linear memory each app holds
//! right now.
//!
//! This module is the in-process registry. It deliberately does not use the
//! `metrics` facade: that crate is not in the framework's dependency graph and
//! a hosted counter is just an atomic. [`PluginStore::metrics_snapshot`] reads
//! this registry, the live pools (size, in-flight, memory) and the durable
//! outbox in one pass; the System Console serves that snapshot as JSON.
//!
//! [`PluginStore::metrics_snapshot`]: crate::PluginStore::metrics_snapshot
//!
//! # Cardinality
//!
//! Labels are `app` and `export` only. A request id is per request and would
//! create an unbounded series; it belongs on the trace line of that request,
//! never in this registry.

use std::collections::HashMap;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, OnceLock};
use std::time::Duration;

use parking_lot::RwLock;
use serde::Serialize;

use crate::store::EventOutboxSnapshot;

/// How one guest call ended.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum CallOutcome {
    /// The guest answered, whatever the status its payload carried.
    Ok,
    /// The guest answered the typed `error` variant.
    Error,
    /// The epoch deadline expired.
    Timeout,
    /// The guest trapped (a panic, `unreachable`, an invalid memory access…).
    Trap,
}

/// The counters of one `(app, export)` pair.
#[derive(Debug, Default)]
struct Counters {
    calls: AtomicU64,
    errors: AtomicU64,
    timeouts: AtomicU64,
    traps: AtomicU64,
    duration_ms_total: AtomicU64,
    duration_ms_max: AtomicU64,
    lock_wait_ms_total: AtomicU64,
    lock_wait_ms_max: AtomicU64,
}

/// The exports the runtime records.
///
/// A fixed array gives the hot path one atomic load instead of a lock plus a
/// hash lookup on every guest call. An export outside this list still works
/// through the fallback map, so adding a new runtime export does not lose its
/// counters.
const KNOWN_EXPORTS: [&str; 9] = [
    "describe",
    "doctype-event",
    "handle-datagram",
    "handle-job",
    "handle-request",
    "handle-stream",
    "handle-stream-event",
    "ui-asset",
    "ui-widget",
];

/// The registry of one app, shared by every instance of its pool.
///
/// One instance is enough: the pool owns it and every `Plugin` built for that
/// pool holds the same `Arc`, so a call that lands on instance 3 still lands in
/// the app's counters.
#[derive(Debug)]
pub struct AppMetrics {
    app: String,
    /// One lazily-created counter block per known export, indexed by
    /// [`export_slot`].
    known: [OnceLock<Arc<Counters>>; KNOWN_EXPORTS.len()],
    /// Exports the runtime does not enumerate here (future or tool-only names).
    other: RwLock<HashMap<&'static str, Arc<Counters>>>,
}

impl AppMetrics {
    /// Create the registry of `app`.
    #[must_use]
    pub fn new(app: impl Into<String>) -> Arc<Self> {
        Arc::new(Self {
            app: app.into(),
            known: std::array::from_fn(|_| OnceLock::new()),
            other: RwLock::new(HashMap::new()),
        })
    }

    /// The app these counters belong to.
    #[must_use]
    pub fn app(&self) -> &str {
        &self.app
    }

    fn counters(&self, export: &'static str) -> Arc<Counters> {
        if let Some(slot) = export_slot(export) {
            return Arc::clone(self.known[slot].get_or_init(|| Arc::new(Counters::default())));
        }
        // Unknown names are rare (a new export compiled against an older
        // registry); keep the original read-then-write map path for them.
        if let Some(counters) = self.other.read().get(export) {
            return Arc::clone(counters);
        }
        Arc::clone(self.other.write().entry(export).or_default())
    }

    /// Record one finished call.
    pub(crate) fn record(&self, export: &'static str, duration: Duration, outcome: CallOutcome) {
        let counters = self.counters(export);
        let millis = millis(duration);
        counters.calls.fetch_add(1, Ordering::Relaxed);
        counters
            .duration_ms_total
            .fetch_add(millis, Ordering::Relaxed);
        counters
            .duration_ms_max
            .fetch_max(millis, Ordering::Relaxed);
        match outcome {
            CallOutcome::Ok => {}
            CallOutcome::Error => {
                counters.errors.fetch_add(1, Ordering::Relaxed);
            }
            CallOutcome::Timeout => {
                counters.errors.fetch_add(1, Ordering::Relaxed);
                counters.timeouts.fetch_add(1, Ordering::Relaxed);
            }
            CallOutcome::Trap => {
                counters.errors.fetch_add(1, Ordering::Relaxed);
                counters.traps.fetch_add(1, Ordering::Relaxed);
            }
        }
    }

    /// Record how long one call waited for the instance lock.
    pub(crate) fn record_lock_wait(&self, export: &'static str, wait: Duration) {
        let counters = self.counters(export);
        let millis = millis(wait);
        counters
            .lock_wait_ms_total
            .fetch_add(millis, Ordering::Relaxed);
        counters
            .lock_wait_ms_max
            .fetch_max(millis, Ordering::Relaxed);
    }

    /// One row per export, sorted for a stable wire shape.
    #[must_use]
    pub fn exports(&self) -> Vec<ExportMetrics> {
        let mut rows: Vec<ExportMetrics> = KNOWN_EXPORTS
            .iter()
            .enumerate()
            .filter_map(|(slot, export)| {
                self.known[slot]
                    .get()
                    .map(|counters| row(*export, counters))
            })
            .collect();
        let other = self.other.read();
        rows.extend(
            other
                .iter()
                .map(|(export, counters)| row(*export, counters)),
        );
        drop(other);
        rows.sort_by(|a, b| a.export.cmp(&b.export));
        rows
    }

    /// Calls, errors, timeouts and traps summed over every export.
    #[must_use]
    pub fn totals(&self) -> ExportMetrics {
        let mut total = ExportMetrics {
            export: "all".to_string(),
            ..Default::default()
        };
        for row in self.exports() {
            total.calls += row.calls;
            total.errors += row.errors;
            total.timeouts += row.timeouts;
            total.traps += row.traps;
            total.duration_ms_total += row.duration_ms_total;
            total.duration_ms_max = total.duration_ms_max.max(row.duration_ms_max);
            total.lock_wait_ms_total += row.lock_wait_ms_total;
            total.lock_wait_ms_max = total.lock_wait_ms_max.max(row.lock_wait_ms_max);
        }
        total
    }
}

/// Counters of one export of one app.
#[derive(Debug, Clone, Default, Serialize)]
pub struct ExportMetrics {
    pub export: String,
    pub calls: u64,
    pub errors: u64,
    pub timeouts: u64,
    pub traps: u64,
    /// Sum of every call's wall-clock duration since boot.
    pub duration_ms_total: u64,
    /// The slowest call seen since boot.
    pub duration_ms_max: u64,
    /// Sum of every call's wait for the instance lock since boot.
    pub lock_wait_ms_total: u64,
    /// The longest single lock wait seen since boot.
    pub lock_wait_ms_max: u64,
}

/// One app's slice of the snapshot: counters plus the live-pool gauges.
#[derive(Debug, Clone, Default, Serialize)]
pub struct AppMetricsSnapshot {
    pub app: String,
    /// Instances currently in the app's pool.
    pub pool_size: u64,
    /// Calls holding an instance right now.
    pub in_flight: u64,
    /// Live linear memory across the pool, in bytes.
    pub memory_bytes: u64,
    /// The per-instance ceiling the runtime configured.
    pub max_memory_bytes: u64,
    /// Traps summed over every export of this app.
    pub traps: u64,
    pub exports: Vec<ExportMetrics>,
}

/// Install-wide counters.
#[derive(Debug, Clone, Default, Serialize)]
pub struct MetricsTotals {
    pub apps: u64,
    pub calls: u64,
    pub errors: u64,
    pub timeouts: u64,
    pub traps: u64,
    pub pool_size: u64,
    pub in_flight: u64,
    pub memory_bytes: u64,
}

/// OS-level metrics of one process-isolated app.
#[derive(Debug, Clone, Default, Serialize)]
pub struct ProcessAppMetrics {
    pub app: String,
    pub rss_bytes: u64,
    pub cpu_user_ms: u64,
    pub cpu_system_ms: u64,
}

/// The complete snapshot served by `GET /api/console/metrics`.
#[derive(Debug, Clone, Default, Serialize)]
pub struct MetricsSnapshot {
    pub apps: Vec<AppMetricsSnapshot>,
    /// Process-isolated apps: RSS/CPU from `/proc`, separate from the
    /// in-process wasm counters.
    pub process: Vec<ProcessAppMetrics>,
    pub totals: MetricsTotals,
    /// The durable event queue this process shares with the desk.
    pub outbox: EventOutboxSnapshot,
}

impl MetricsSnapshot {
    /// Aggregate `apps` and attach the outbox snapshot.
    #[must_use]
    pub fn new(mut apps: Vec<AppMetricsSnapshot>, outbox: EventOutboxSnapshot) -> Self {
        apps.sort_by(|a, b| a.app.cmp(&b.app));
        let mut totals = MetricsTotals {
            apps: apps.len() as u64,
            ..Default::default()
        };
        for app in &apps {
            totals.calls += app.exports.iter().map(|row| row.calls).sum::<u64>();
            totals.errors += app.exports.iter().map(|row| row.errors).sum::<u64>();
            totals.timeouts += app.exports.iter().map(|row| row.timeouts).sum::<u64>();
            totals.traps += app.exports.iter().map(|row| row.traps).sum::<u64>();
            totals.pool_size += app.pool_size;
            totals.in_flight += app.in_flight;
            totals.memory_bytes += app.memory_bytes;
        }
        Self {
            apps,
            process: Vec::new(),
            totals,
            outbox,
        }
    }
}

/// The slot of a known export, or `None` for the fallback map.
fn export_slot(export: &'static str) -> Option<usize> {
    KNOWN_EXPORTS.binary_search(&export).ok()
}

/// Project the atomics of one counter block onto the wire row.
fn row(export: &str, counters: &Counters) -> ExportMetrics {
    ExportMetrics {
        export: export.to_string(),
        calls: counters.calls.load(Ordering::Relaxed),
        errors: counters.errors.load(Ordering::Relaxed),
        timeouts: counters.timeouts.load(Ordering::Relaxed),
        traps: counters.traps.load(Ordering::Relaxed),
        duration_ms_total: counters.duration_ms_total.load(Ordering::Relaxed),
        duration_ms_max: counters.duration_ms_max.load(Ordering::Relaxed),
        lock_wait_ms_total: counters.lock_wait_ms_total.load(Ordering::Relaxed),
        lock_wait_ms_max: counters.lock_wait_ms_max.load(Ordering::Relaxed),
    }
}

fn millis(duration: Duration) -> u64 {
    u64::try_from(duration.as_millis()).unwrap_or(u64::MAX)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn counters_are_per_export_and_summed() {
        let metrics = AppMetrics::new("crm");
        metrics.record("handle-request", Duration::from_millis(30), CallOutcome::Ok);
        metrics.record("handle-request", Duration::from_millis(10), CallOutcome::Ok);
        metrics.record("handle-job", Duration::from_millis(5), CallOutcome::Trap);

        let rows = metrics.exports();
        let request = rows
            .iter()
            .find(|row| row.export == "handle-request")
            .expect("request row");
        assert_eq!(request.calls, 2);
        assert_eq!(request.duration_ms_total, 40);
        assert_eq!(request.duration_ms_max, 30);
        assert_eq!(request.traps, 0);

        let job = rows
            .iter()
            .find(|row| row.export == "handle-job")
            .expect("job row");
        assert_eq!(job.traps, 1);
        assert_eq!(job.errors, 1);

        let totals = metrics.totals();
        assert_eq!(totals.calls, 3);
        assert_eq!(totals.traps, 1);
        assert_eq!(totals.errors, 1);
    }

    /// A name outside the fixed list still records; the fast path is an
    /// optimisation, not a closed set.
    #[test]
    fn an_unknown_export_falls_back_to_the_map() {
        let metrics = AppMetrics::new("crm");
        metrics.record("custom-export", Duration::from_millis(3), CallOutcome::Ok);
        let row = metrics
            .exports()
            .into_iter()
            .find(|row| row.export == "custom-export")
            .expect("fallback row");
        assert_eq!(row.calls, 1);
    }

    #[test]
    fn lock_wait_is_tracked_separately_from_duration() {
        let metrics = AppMetrics::new("crm");
        metrics.record("handle-request", Duration::from_millis(12), CallOutcome::Ok);
        metrics.record_lock_wait("handle-request", Duration::from_millis(80));
        metrics.record_lock_wait("handle-request", Duration::from_millis(20));

        let row = &metrics.exports()[0];
        assert_eq!(row.lock_wait_ms_total, 100);
        assert_eq!(row.lock_wait_ms_max, 80);
        assert_eq!(row.duration_ms_total, 12);
    }
}
