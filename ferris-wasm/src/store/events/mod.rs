//! Lifecycle-event dispatch: the before-points and the durable after-point
//! outbox drained by a dedicated thread.
//!
//! Both the direct and the queued path are `async` now; the drainer thread
//! drives each dispatch with [`crate::setup::block_on`], which is the same
//! runtime the CLI's load path uses. Re-entrancy (a guest call triggering a
//! `doctype_event` on the same instance) is tracked with a task-local, because
//! the component-model event loop may resume a call on another worker thread.
//!
//! **After-points are durable.** The event is written to
//! [`super::outbox::TAB_APP_EVENT_OUTBOX`] before any delivery attempt, so a
//! full queue, a restart, a hot reload or a trap can delay it but never lose
//! it. A failed delivery is retried with exponential backoff and ends in
//! `dead` (queryable and reprocessable), never in a silent drop.

use std::sync::atomic::Ordering;
use std::sync::{Arc, mpsc};

use anyhow::Result;
use tracing::{error, warn};

use ferris_auth::User;

use super::registry::PluginStore;

/// How long the event drainer waits for the load path's `DocType` registration
/// before its first database query.
///
/// [`PluginStore::swap_load_and_wire`] and [`PluginStore::publish_component`]
/// start the drainer as soon as the component is published, but their callers
/// register the app's `DocTypes` immediately afterwards. With SQLite's single
/// effective connection, a drainer querying the outbox while registration runs
/// its setup DDL is the `pool exhausted` this wait removes. The gate opens as
/// soon as registration finishes; the bound only covers a caller that never
/// registers at all.
const DRAINER_REGISTRATION_GRACE: std::time::Duration = std::time::Duration::from_secs(1);

tokio::task_local! {
    /// True while this task is already dispatching a `doctype_event`. A guest
    /// that writes a document from inside its own event handler would
    /// otherwise re-enter the same instance and deadlock on the store lock.
    pub(super) static DISPATCHING: bool;
}

/// Whether the current task is already dispatching a plugin event.
pub(super) fn dispatching() -> bool {
    DISPATCHING.try_with(|inside| *inside).unwrap_or(false)
}

impl PluginStore {
    /// Forward an `after-*` (`created`, `after-save`, …) lifecycle event to the
    /// app that owns `doctype`.
    ///
    /// The event is persisted first and delivered second. The row survives a
    /// restart and a trap; if the instance is busy the drainer retries it. An
    /// unowned `DocType` still reaches nobody (fail-closed); it is not written
    /// to the outbox because there is no owner to address.
    ///
    /// `user` is the ambient identity of the operation that raised the event;
    /// the plugin's `session` imports see it (fail-closed when `None`).
    ///
    /// # Errors
    ///
    /// Returns an error only when the event could not be **persisted** (the
    /// outbox write failed). A guest rejection is recorded on the row and
    /// retried, so it does not fail the already-committed document write.
    pub async fn on_doctype_event(
        &self,
        event: &str,
        doctype: &str,
        name: &str,
        data: &str,
        user: Option<User>,
    ) -> Result<()> {
        self.on_doctype_event_with_context(event, doctype, name, data, user, None)
            .await
    }

    /// [`Self::on_doctype_event`] carrying the request correlation id.
    ///
    /// The hook context knows which request raised the write; persisting it
    /// lets an operator correlate an outbox row with the request that produced
    /// it without a second event store.
    ///
    /// # Errors
    ///
    /// Same as [`Self::on_doctype_event`]: only a failed persist is an error.
    pub async fn on_doctype_event_with_context(
        &self,
        event: &str,
        doctype: &str,
        name: &str,
        data: &str,
        user: Option<User>,
        request_id: Option<&str>,
    ) -> Result<()> {
        let Some(plugin) = self.owner_plugin(doctype) else {
            self.note_unowned_doctype(doctype);
            return Ok(());
        };
        let app = plugin.name().to_string();
        let id = self
            .enqueue_event(super::outbox::NewEvent {
                app: &app,
                event,
                doctype,
                docname: name,
                payload: data,
                user: user.as_ref(),
                request_id,
            })
            .await?;
        self.wake_event_drainer();
        if dispatching() {
            // This call is itself running inside another event dispatch; the
            // drainer must deliver the row after the current call returns.
            return Ok(());
        }
        // Keep the historical low latency when the instance is idle. The row is
        // already durable, so a busy/trapping guest just leaves it for the
        // drainer; nothing is lost either way.
        if let Err(e) = self.deliver_event_now(&id).await {
            warn!(app = %app, event, doctype, name, id = %id, error = %e, "immediate doctype event delivery failed; the row stays in the outbox");
        }
        Ok(())
    }

    /// Forward a **before** point (`before-insert`, `before-save`) to the app
    /// that owns `doctype` and let its verdict decide the write: the guest's
    /// `error` propagates so the engine aborts the row. Unlike
    /// [`Self::on_doctype_event`] this never queues — a deferred verdict would
    /// arrive after the write it was meant to gate — so it blocks on the
    /// instance when another thread holds it.
    ///
    /// A `DocType` no loaded app owns has no plugin gate: the point is not
    /// delivered anywhere (there is nothing to ask) and the write proceeds.
    /// What it must **not** do is ask the most recently loaded app, which would
    /// let one app reject another app's writes (P0-6/SEC-05).
    ///
    /// When the event is raised from *inside* the plugin's own call (`docstore`
    /// write) the single instance cannot be re-entered, so the point cannot be
    /// run. The write is **refused** with a validation error instead of being
    /// allowed unvalidated: a plugin that intends to skip its own events uses
    /// the explicit `docstore::write-no-events`, which the hook checks before
    /// this method is reached.
    ///
    /// # Errors
    ///
    /// Returns the plugin's rejection when its `doctype_event` export fails, and
    /// a validation error when a `before-*` point cannot run because the guest
    /// instance is already executing.
    pub async fn on_doctype_event_pre(
        &self,
        event: &str,
        doctype: &str,
        name: &str,
        data: &str,
        user: Option<User>,
    ) -> std::result::Result<(), crate::WasmError> {
        // Resolve before touching the instance: `in_guest_call` is checked
        // first, below, and this lookup is host-side only (no guest call), so
        // neither branch can deadlock on a locked instance.
        let Some(plugin) = self.owner_plugin(doctype) else {
            self.note_unowned_doctype(doctype);
            return Ok(());
        };
        // A `before-*` raised from inside a guest call — the plugin's own
        // `docstore.create`/`update` during `handle-stream`/`handle-request` —
        // cannot re-enter the locked instance. Refuse instead of deadlocking,
        // and instead of letting the write through unvalidated.
        if crate::plugin::in_guest_call() {
            return Err(Self::before_unavailable(
                plugin.name(),
                event,
                doctype,
                name,
                "inside the plugin's own guest call",
            ));
        }
        if dispatching() {
            return Err(Self::before_unavailable(
                plugin.name(),
                event,
                doctype,
                name,
                "while another doctype event is already dispatching",
            ));
        }
        let plugin_name = plugin.name().to_string();
        DISPATCHING
            .scope(true, async {
                let res = plugin
                    .on_doctype_event(event, doctype, name, data, user)
                    .await;
                self.guard_trap(res, &plugin_name).await
            })
            .await
    }

    /// The typed refusal for a `before-*` point that cannot be dispatched.
    ///
    /// `ValidationFailed` (422) because the guest asked to write without the
    /// validation it declared; the message names the explicit opt-out so the
    /// fix is mechanical.
    fn before_unavailable(
        app: &str,
        event: &str,
        doctype: &str,
        name: &str,
        reason: &str,
    ) -> crate::WasmError {
        crate::WasmError::PluginError {
            name: app.to_string(),
            call: "doctype-event",
            kind: crate::PluginErrorKind::ValidationFailed,
            message: format!(
                "`{event}` cannot run {reason} for {doctype}/{name}; \
                 use `docstore::write-no-events` to skip plugin events explicitly"
            ),
        }
    }

    /// Warn once that no loaded app owns `doctype`, so a busy install reports
    /// the misconfiguration instead of silently observing nothing.
    fn note_unowned_doctype(&self, doctype: &str) {
        if self.notice_once(format!("doctype:{doctype}")) {
            warn!(
                doctype,
                "doctype event has no owning app; dropped (fail-closed)"
            );
        }
    }

    /// Start the dedicated event drainer once.
    ///
    /// The thread owns no runtime: each drain pass is driven with
    /// [`crate::setup::block_on`], the one multi-thread runtime the plugin layer
    /// shares. Called from any context (dev startup, hot reload); building a
    /// runtime here would require an empty reactor and would duplicate the
    /// setup pool.
    ///
    /// The first query waits for [`Self::mark_registration_complete`], up to
    /// [`DRAINER_REGISTRATION_GRACE`]: a load path starts the drainer before its
    /// caller registers the app's `DocTypes`, and both need the same database
    /// connection. An explicit [`Self::start_event_drainer`] (or
    /// [`Self::wire_engine_events`]) opens the gate immediately, since those
    /// callers are not in the middle of a registration pass.
    pub(super) fn start_drainer(self: &Arc<Self>) {
        if self.wake.get().is_some() {
            return;
        }
        let (tx, rx) = mpsc::channel::<()>();
        let _ = self.wake.set(tx);
        let (gate_tx, gate_rx) = mpsc::channel::<()>();
        let _ = self.drainer_gate.set(gate_tx.clone());
        // Store-then-check pairs with `mark_registration_complete`'s
        // store-then-send, so a registration that races with this call either
        // finds the sender or is found by this check.
        if self.registration_complete.load(Ordering::Acquire) {
            let _ = gate_tx.send(());
        }
        let store = self.clone();
        std::thread::Builder::new()
            .name("ferris-plugin-events".into())
            .spawn(move || drain_loop(&store, &rx, &gate_rx))
            .ok();
    }

    /// Release a drainer waiting for the post-swap `DocType` registration.
    ///
    /// Called once the app's metadata was applied (including an empty bundle:
    /// the caller finished registering), and immediately by the explicit start
    /// paths. Idempotent.
    pub(super) fn mark_registration_complete(&self) {
        self.registration_complete.store(true, Ordering::Release);
        if let Some(gate) = self.drainer_gate.get() {
            let _ = gate.send(());
        }
    }

    /// Public alias of the internal drainer start, for hosts that build a store
    /// without the wiring path (`ferris dev` tests, tools).
    ///
    /// An explicit start means the caller is done registering, so the drainer
    /// begins immediately instead of waiting for the registration grace.
    pub fn start_event_drainer(self: &Arc<Self>) {
        self.start_drainer();
        self.mark_registration_complete();
    }
}

/// Background loop delivering durable events. Waits for the registration gate,
/// then for a wake or for the next retry deadline, then drains every due row
/// app by app. Self-triggered events fired from inside a dispatch are written to
/// the outbox and picked up once the current instance call returns instead of
/// deadlocking it.
fn drain_loop(store: &Arc<PluginStore>, rx: &mpsc::Receiver<()>, gate: &mpsc::Receiver<()>) {
    // The load paths start this thread before their caller finishes
    // registering the app's `DocTypes`; on SQLite both operations share the one
    // connection. Wait for that registration (or a short bound when the caller
    // registers nothing) before touching the database.
    let _ = gate.recv_timeout(DRAINER_REGISTRATION_GRACE);
    let mut last_recovery = std::time::Instant::now()
        .checked_sub(std::time::Duration::from_secs(60))
        .unwrap_or_else(std::time::Instant::now);
    loop {
        // A crash can leave rows `delivering`; another live process must
        // recover them too, so the sweep runs on a timer, not only at boot.
        if last_recovery.elapsed() >= std::time::Duration::from_secs(60) {
            last_recovery = std::time::Instant::now();
            match crate::setup::block_on(store.recover_stale_event_deliveries()) {
                Ok(0) => {}
                Ok(recovered) => warn!(
                    recovered,
                    "requeued doctype events left `delivering` by a previous process"
                ),
                Err(e) => error!(error = %e, "could not recover stale doctype event deliveries"),
            }
        }
        let wait = crate::setup::block_on(store.next_event_retry_delay())
            .ok()
            .flatten()
            .unwrap_or(std::time::Duration::from_secs(3_600));
        match rx.recv_timeout(wait) {
            Ok(()) | Err(mpsc::RecvTimeoutError::Timeout) => {}
            Err(mpsc::RecvTimeoutError::Disconnected) => return,
        }
        loop {
            match crate::setup::block_on(store.drain_event_outbox()) {
                Ok(0) => break,
                Ok(_) => {}
                Err(e) => {
                    error!(error = %e, "doctype event outbox drain failed");
                    break;
                }
            }
        }
    }
}
#[cfg(test)]
mod tests;
