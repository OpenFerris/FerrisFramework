//! The realtime implementation of `ferris_api::notify::Notifier`.
//!
//! `ferris-api` publishes committed document changes through a port instead of
//! depending on `ferris-realtime`. This adapter is the other half: the server
//! knows both sides, so it installs a sink that forwards to the realtime
//! engine's process-wide handler. Without the `realtime` feature the default
//! sink stays in place and every notification is a no-op.
//!
//! The composition root installs the same sink in two places: the process-wide
//! `ferris-api` slot (so document writes publish) and `ServiceHandles` (so a
//! module can publish without reaching for the static).

#[cfg(feature = "realtime")]
use std::sync::Arc;

use ferris_api::notify::Notifier;

#[cfg(feature = "realtime")]
use ferris_core::Value;

/// Forward every event to the realtime engine's process-wide handler.
#[cfg(feature = "realtime")]
struct RealtimeNotifier;

#[cfg(feature = "realtime")]
fn report(result: ferris_core::Result<()>) {
    if let Err(error) = result {
        tracing::warn!("realtime document notification failed: {error}");
    }
}

#[cfg(feature = "realtime")]
impl Notifier for RealtimeNotifier {
    fn doc_inserted(&self, doctype: &str, name: &str, doc: &Value) {
        report(ferris_realtime::notify_doc_insert(
            doctype,
            name,
            doc.clone(),
        ));
    }

    fn doc_updated(
        &self,
        doctype: &str,
        name: &str,
        doc: &Value,
        changes: &Value,
        previous: &Value,
    ) {
        report(ferris_realtime::notify_doc_update(
            doctype,
            name,
            doc.clone(),
            changes.clone(),
            previous.clone(),
        ));
    }

    fn doc_deleted(&self, doctype: &str, name: &str, previous: Option<&Value>) {
        report(ferris_realtime::notify_doc_delete(
            doctype,
            name,
            previous.cloned(),
        ));
    }

    fn doc_submitted(&self, doctype: &str, name: &str, doc: &Value) {
        report(ferris_realtime::notify_doc_submit(
            doctype,
            name,
            doc.clone(),
        ));
    }

    fn doc_cancelled(&self, doctype: &str, name: &str, doc: &Value) {
        report(ferris_realtime::notify_doc_cancel(
            doctype,
            name,
            doc.clone(),
        ));
    }
}

/// The sink this build installs, so the composition root can put the same
/// implementation in `ServiceHandles` before the router installs the global.
#[cfg(feature = "realtime")]
pub fn realtime_notifier() -> Arc<dyn Notifier> {
    Arc::new(RealtimeNotifier)
}

/// Without the `realtime` feature there is no sink; the port stays unwired.
#[cfg(not(feature = "realtime"))]
pub fn realtime_notifier() -> Arc<dyn Notifier> {
    Arc::new(ferris_core::ports::NoopNotifier)
}

/// Install the realtime sink. First installation wins; a second boot (or a hot
/// reload) keeps the live handler, exactly like `ferris_realtime` itself.
#[cfg(feature = "realtime")]
pub fn install_realtime_notifier() {
    if ferris_api::notify::install(realtime_notifier()) {
        tracing::info!("document notifications wired to the realtime engine");
    } else {
        tracing::warn!("a document notifier is already installed; keeping the first one");
    }
}

/// Without the `realtime` feature there is no sink to install; the default
/// no-op stays in place.
#[cfg(not(feature = "realtime"))]
pub fn install_realtime_notifier() {}
