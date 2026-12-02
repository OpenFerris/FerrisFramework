//! The Virtual `DocType` bridge: dispatch to the reserved `virtual-call` route.
//!
//! A `DocType` an app declares with `is_virtual: true` owns no `tab…` rows; the
//! engine delegates `list`/`get`/`create`/`update`/`delete`/`count` to the
//! provider registered for it. [`Plugin::virtual_call`] is the host half of that
//! provider. It rides on the existing `handle-request` export under the reserved
//! route id [`VIRTUAL_ROUTE_ID`] instead of a new world export: a new required
//! export makes every component compiled against the previous contract fail to
//! instantiate (`no export 'virtual-call' found`, verified against the 0.4.0
//! fixtures of that wave), so the provider is additive by construction this way.
//!
//! The request carries the operation in a JSON envelope; a `200` answer is the
//! op's JSON, and every other status is turned back into the typed
//! `types::error` the adapter maps onto the core taxonomy. The user binding,
//! the call deadline and the trap guard are the ones
//! [`Plugin::handle_request_for_route`] already owns.
//!
//! Two failure modes must never reach the server:
//!
//! * **re-entry** — a guest that calls `data::data.list` on its own virtual
//!   `DocType` from inside `handle-request` would try to lock the instance it is
//!   already running on. The task-scoped flag in [`crate::plugin`] detects it
//!   and the call fails with a typed error instead of deadlocking;
//! * **a trap or an expired deadline** — wasmtime returns an error, the caller
//!   maps it to a typed `virtual-provider-failed`/`timeout`, and the process
//!   keeps serving every other app.

use ferris_auth::User;
use serde_json::json;

use super::instance::Plugin;
use crate::error::{PluginErrorKind, Result as FResult, WasmError};
use crate::{Request, Response};

/// The reserved `route-id` the host uses for a Virtual `DocType` operation.
///
/// No inbound request can carry it: the router only dispatches declared route
/// ids, [`crate::PLUGIN_ROUTE_ID`] and `method:<name>`. It is documented on
/// `handle-request` in `wit/ferris.wit`.
pub const VIRTUAL_ROUTE_ID: &str = "virtual-call";

impl Plugin {
    /// Ask the guest for one Virtual `DocType` operation.
    ///
    /// `op` is the wire token (`list`/`get`/`create`/`update`/`delete`/`count`),
    /// `payload` the JSON the contract documents, and `user` the caller the
    /// engine authorized. The answer is the guest's JSON string, unparsed: the
    /// adapter that knows the operation and its type parses it.
    ///
    /// # Errors
    ///
    /// Returns [`WasmError::VirtualReentry`] when the calling task is already
    /// inside this instance, [`WasmError::PluginError`] for the typed error the
    /// guest answered (or the status it chose), [`WasmError::Timeout`] when the
    /// epoch deadline interrupted it, and [`WasmError::Trap`] when the guest
    /// otherwise trapped.
    ///
    /// **Synchronous on purpose.** The Core `VirtualDoctypeProvider` trait
    /// (`ferris_document::engine::support::virtual_fields`) is synchronous, so
    /// this is the one bridge that still has to drive an async guest call from a
    /// sync caller. It is the only remaining `setup::block_on` on the request
    /// path, it runs off the caller's worker (`setup::block_on` moves the future
    /// to the plugin-setup runtime when the caller is inside one), and the
    /// re-entry check below happens *before* crossing it, on the caller's own
    /// task, where the task-scoped flag is still visible.
    pub fn virtual_call(
        &self,
        op: &str,
        doctype: &str,
        name: Option<&str>,
        payload: &str,
        user: Option<User>,
    ) -> FResult<String> {
        // Checked before the request path, which would wait on the instance
        // lock the current task already holds.
        if crate::plugin::in_guest_call() {
            return Err(WasmError::VirtualReentry {
                doctype: doctype.to_string(),
            });
        }
        let payload: serde_json::Value = if payload.trim().is_empty() {
            serde_json::Value::Null
        } else {
            serde_json::from_str(payload).map_err(|error| WasmError::VirtualPayload {
                doctype: doctype.to_string(),
                message: error.to_string(),
            })?
        };
        let envelope = serde_json::to_vec(&json!({
            "op": op,
            "doctype": doctype,
            "name": name,
            "payload": payload,
        }))
        .map_err(|error| WasmError::VirtualPayload {
            doctype: doctype.to_string(),
            message: error.to_string(),
        })?;
        let request = Request {
            method: "POST".to_string(),
            path: "/virtual-call".to_string(),
            query: String::new(),
            headers: vec![("content-type".to_string(), "application/json".to_string())],
            body: envelope,
            client_identity: None,
        };
        let response = crate::setup::block_on(self.handle_request_with_wait_owned(
            VIRTUAL_ROUTE_ID,
            request,
            user,
            Some(super::call::VIRTUAL_LOCK_BUDGET),
            crate::budget::CallKind::Http,
        ))?;
        answer(&self.name, doctype, response)
    }
}

/// Read the answer body, or turn the guest's status into its typed error.
fn answer(plugin: &str, doctype: &str, response: Response) -> FResult<String> {
    let status = response.status;
    if (200..300).contains(&status) {
        return String::from_utf8(response.body).map_err(|error| WasmError::VirtualPayload {
            doctype: doctype.to_string(),
            message: format!("the answer is not UTF-8: {error}"),
        });
    }
    let message = String::from_utf8_lossy(&response.body).into_owned();
    let message = if message.trim().is_empty() {
        format!("the app answered HTTP {status} for a virtual-call")
    } else {
        message
    };
    let kind = match status {
        401 | 403 => PluginErrorKind::PermissionDenied,
        404 => PluginErrorKind::NotFound,
        409 => PluginErrorKind::Conflict,
        400 | 422 => PluginErrorKind::ValidationFailed,
        429 => PluginErrorKind::RateLimited(1),
        504 => PluginErrorKind::Timeout,
        _ => PluginErrorKind::Internal,
    };
    Err(WasmError::PluginError {
        name: plugin.to_string(),
        call: "virtual-call",
        kind,
        message,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::host_impl::RealHostState;
    use crate::runtime::{RuntimeConfig, SharedRuntime};
    use std::path::Path;
    use std::sync::Arc;

    /// A guest that asks for its own virtual `DocType` from inside an export
    /// cannot re-enter the instance it is running on. The bridge refuses with a
    /// typed error instead of deadlocking on the store lock.
    ///
    /// The guard is checked before the instance lock, so any component proves
    /// it; `probe-ok` is the fixture every other host test already builds.
    #[tokio::test(flavor = "multi_thread")]
    async fn a_virtual_call_from_inside_a_guest_call_is_typed() {
        let path = Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("tests/fixtures/probe-ok/target/wasm32-wasip2/debug/probe_ok.wasm");
        if !path.exists() {
            eprintln!(
                "SKIPPED: cargo build --target wasm32-wasip2 --manifest-path ferris-wasm/tests/fixtures/probe-ok/Cargo.toml"
            );
            return;
        }
        let bytes = std::fs::read(&path).expect("read probe-ok.wasm");
        let runtime = Arc::new(
            SharedRuntime::new(RuntimeConfig {
                enable_epoch_interrupts: false,
                ..Default::default()
            })
            .expect("SharedRuntime"),
        );
        let db = crate::setup::block_on(ferris_db::memory_db()).expect("memory db");
        let plugin = Plugin::from_bytes(
            &runtime,
            RealHostState::for_pool(db),
            "probe".to_string(),
            &bytes,
        )
        .await
        .expect("probe-ok instantiates");

        // `invoke` marks the task as being inside a guest call, exactly as a
        // running guest export does. The nested call must return before it
        // touches the store lock (and before it could nest `run_concurrent`).
        let outcome = plugin
            .invoke(
                "virtual-call",
                crate::budget::CallKind::Http,
                async |_accessor, _instance| {
                    Ok(Ok(plugin.virtual_call(
                        "count",
                        "ProbeVirtual",
                        None,
                        "{}",
                        None,
                    )))
                },
            )
            .await
            .expect("the guard itself must not fail");
        assert!(
            matches!(outcome, Err(WasmError::VirtualReentry { ref doctype }) if doctype == "ProbeVirtual"),
            "expected a typed re-entry refusal, got {outcome:?}"
        );
    }
}
