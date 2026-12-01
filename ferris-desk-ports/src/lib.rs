//! Infrastructure ports for the Ferris Desk.
//!
//! A port is a trait the **adapter** implements and the shell calls: HTTP,
//! local persistence, realtime, clock and message catalogue. The core
//! (`ferris-desk-core`) does not use these types — it only emits
//! [`Effect`](ferris_desk_core::Effect)s. The shell is what turns an effect into
//! a port call.
//!
//! Two rules keep the ports honest:
//!
//! 1. **No runtime.** No `tokio`, no `wasm-bindgen`, no `web-sys`. A port is a
//!    signature; the adapter brings the runtime.
//! 2. **No `Send`.** The browser's `fetch` and a Tauri webview both produce
//!    `!Send` futures, and a `Send` bound would force a second executor into the
//!    wasm bundle. A native caller that needs `Send` adapts at its own edge.

#![forbid(unsafe_code)]

use ferris_desk_core::wire::{ApiRequest, ApiResponse};
use serde::{Deserialize, Serialize};
use ts_rs::TS;

/// Something went wrong before a response existed.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct PortError {
    /// Stable machine-readable code (`network`, `offline`, `parse`, `storage`).
    pub code: String,
    /// Human-readable detail, for the client log — never shown as a field error.
    pub message: String,
}

impl PortError {
    #[must_use]
    pub fn new(code: impl Into<String>, message: impl Into<String>) -> Self {
        Self {
            code: code.into(),
            message: message.into(),
        }
    }

    #[must_use]
    pub fn network(message: impl Into<String>) -> Self {
        Self::new("network", message)
    }

    #[must_use]
    pub fn offline() -> Self {
        Self::new("offline", "no network available")
    }

    #[must_use]
    pub fn parse(message: impl Into<String>) -> Self {
        Self::new("parse", message)
    }

    #[must_use]
    pub fn storage(message: impl Into<String>) -> Self {
        Self::new("storage", message)
    }
}

/// Executes HTTP against the Ferris API.
///
/// The adapter owns base URL resolution, the session cookie, the CSRF header
/// and JSON decoding; the caller sees a request and a decoded response.
#[async_trait::async_trait(?Send)]
pub trait HttpTransport {
    async fn send(&self, request: ApiRequest) -> Result<ApiResponse, PortError>;
}

/// Key/value persistence for drafts, view preferences and per-device settings.
///
/// Synchronous on purpose: `localStorage` is synchronous and a Tauri KV store
/// can be. An adapter that must be async (`IndexedDB`) runs its own queue behind
/// this signature.
pub trait LocalStore {
    /// Read one entry.
    ///
    /// # Errors
    /// The adapter's storage is unavailable or unreadable.
    fn get(&self, key: &str) -> Result<Option<String>, PortError>;
    /// Write one entry.
    ///
    /// # Errors
    /// The adapter's storage is unavailable, full or read-only.
    fn set(&self, key: &str, value: &str) -> Result<(), PortError>;
    /// Drop one entry. Missing keys are not an error.
    ///
    /// # Errors
    /// The adapter's storage is unavailable or read-only.
    fn remove(&self, key: &str) -> Result<(), PortError>;
}

/// A realtime signal: SSE from `/api/notifications/stream` or socket.io.
///
/// Callback-based so the trait stays free of stream types and runtimes. The
/// sink is called once per event, on whatever thread the adapter uses; the
/// shell is responsible for hopping to the UI thread.
pub trait RealtimeStream {
    /// Replace the current subscription. Dropping the previous sink's handle is
    /// the adapter's job.
    fn subscribe(&mut self, topic: &str, sink: Box<dyn Fn(RealtimeEvent) + 'static>);
    fn unsubscribe(&mut self, topic: &str);
}

/// One realtime event, already decoded.
// The payload is JSON: `serde_json::Value` carries floats and cannot be `Eq`.
#[allow(clippy::derive_partial_eq_without_eq)]
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct RealtimeEvent {
    pub topic: String,
    #[serde(default)]
    pub payload: serde_json::Value,
}

/// Wall-clock access, injected so tests are deterministic.
pub trait Clock {
    /// Milliseconds since the Unix epoch.
    fn now_ms(&self) -> i64;
}

/// Resolves catalogue keys into the caller's language.
///
/// The core returns keys (`components.form.validation.required`); this port is
/// how the shell turns them into prose, using the catalogue `/api/i18n`
/// already serves.
pub trait Translator {
    fn translate(&self, key: &str, args: &[(String, String)]) -> String;
}

/// In-memory implementations, for tests and for the first boot before an
/// adapter is installed.
pub mod testing {
    use super::{Clock, LocalStore, PortError, Translator};
    use std::cell::RefCell;
    use std::collections::BTreeMap;

    /// A `LocalStore` backed by a map.
    #[derive(Debug, Default)]
    pub struct MemoryStore {
        entries: RefCell<BTreeMap<String, String>>,
    }

    impl LocalStore for MemoryStore {
        fn get(&self, key: &str) -> Result<Option<String>, PortError> {
            Ok(self.entries.borrow().get(key).cloned())
        }

        fn set(&self, key: &str, value: &str) -> Result<(), PortError> {
            self.entries
                .borrow_mut()
                .insert(key.to_string(), value.to_string());
            Ok(())
        }

        fn remove(&self, key: &str) -> Result<(), PortError> {
            self.entries.borrow_mut().remove(key);
            Ok(())
        }
    }

    /// A clock frozen at `now`.
    #[derive(Debug, Clone, Copy)]
    pub struct FixedClock {
        pub now: i64,
    }

    impl Clock for FixedClock {
        fn now_ms(&self) -> i64 {
            self.now
        }
    }

    /// A translator that echoes the key and its arguments, so a test can assert
    /// exactly which message the core asked for.
    #[derive(Debug, Default, Clone, Copy)]
    pub struct EchoTranslator;

    impl Translator for EchoTranslator {
        fn translate(&self, key: &str, args: &[(String, String)]) -> String {
            if args.is_empty() {
                key.to_string()
            } else {
                format!("{key}{args:?}")
            }
        }
    }
}
