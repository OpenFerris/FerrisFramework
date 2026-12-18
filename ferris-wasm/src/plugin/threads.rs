//! The load-time policy for the WebAssembly threads proposal.
//!
//! Two decisions are made from the **artifact**, never from the guest's
//! descriptor (which is attacker-controlled and only exists after the instance
//! has started):
//!
//! 1. **Which engine.** A component the scanner classifies as needing threads
//!    (a shared memory or a `@threads` operator) may only load on the threaded
//!    engine. With [`RuntimeConfig::wasm_threads`] off it is rejected here,
//!    before compilation.
//! 2. **How much shared memory.** [`wasmtime::StoreLimits`] never observes a
//!    shared memory's growth, so the declared maximum is the only hard ceiling.
//!    The scan's live bound (`Σ defined max × instantiations`) must fit
//!    [`RuntimeConfig::max_shared_memory_bytes`].
//!
//! The third decision — whether the app may **keep** the capability — is made
//! after `describe()` by [`enforce_descriptor`]: the descriptor must declare
//! `threads` and the operator's `grants.toml` must approve it.

use crate::WasmError;
use crate::error::Result as FResult;
use crate::host::Capability;
use crate::runtime::RuntimeConfig;
use crate::sandbox::ComponentThreads;

/// Pick the engine for an artifact, enforcing the threads and shared-memory
/// policy first.
///
/// Returns `true` when the component must run on the threaded engine.
///
/// # Errors
///
/// * [`WasmError::ThreadsDisabled`] when the artifact needs threads and the
///   runtime has the proposal off;
/// * [`WasmError::SharedMemoryLimit`] when the artifact's declared shared
///   memory (initial or maximum, over every instantiation) exceeds
///   [`RuntimeConfig::max_shared_memory_bytes`].
pub fn select_engine(config: &RuntimeConfig, scan: &ComponentThreads, name: &str) -> FResult<bool> {
    if !scan.needs_threads_engine() {
        return Ok(false);
    }
    if !config.wasm_threads {
        return Err(WasmError::ThreadsDisabled {
            name: name.to_string(),
        });
    }
    // Atomics without shared memory need the engine but no shared bytes, so the
    // cap only applies to shared memories. `shared_min_bytes <= shared_max_bytes`
    // for a valid type; the minimum check is kept for malformed artifacts and a
    // clearer error on the initial allocation.
    if scan.shared > 0 {
        let limit = config.max_shared_memory_bytes as u128;
        for shared in [scan.shared_max_bytes, scan.shared_min_bytes] {
            if shared > limit {
                return Err(WasmError::SharedMemoryLimit {
                    name: name.to_string(),
                    shared,
                    limit: config.max_shared_memory_bytes,
                });
            }
        }
    }
    Ok(true)
}

/// The post-instantiation gate: a shared-memory app must declare `threads`
/// **and** the operator must have approved it.
///
/// `requires_threads` comes from the scan (shared memory present, not atomics
/// alone), `declared` from the descriptor and `approved` from `grants.toml`.
///
/// # Errors
///
/// * [`WasmError::ThreadsNotDeclared`] when the descriptor omits `threads`;
/// * [`WasmError::ThreadsNotApproved`] when it declares it but the operator
///   refused the capability.
pub fn enforce_descriptor(
    name: &str,
    requires_threads: bool,
    declared: bool,
    approved: bool,
) -> FResult<()> {
    if !requires_threads || (declared && approved) {
        return Ok(());
    }
    if !declared {
        return Err(WasmError::ThreadsNotDeclared {
            name: name.to_string(),
        });
    }
    Err(WasmError::ThreadsNotApproved {
        name: name.to_string(),
    })
}

/// Whether a descriptor declares the `threads` capability.
pub fn descriptor_declares_threads(
    described: &crate::ferris::framework::descriptor::Descriptor,
) -> bool {
    described
        .capabilities
        .iter()
        .any(|capability| Capability::from_wit(*capability) == Capability::Threads)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::sandbox::scan_component;

    fn config(threads: bool, cap: usize) -> RuntimeConfig {
        RuntimeConfig {
            wasm_threads: threads,
            max_shared_memory_bytes: cap,
            ..Default::default()
        }
    }

    fn scan(wat: &str) -> ComponentThreads {
        scan_component(&wat::parse_str(wat).expect("wat")).expect("scan")
    }

    #[test]
    fn an_ordinary_component_stays_on_the_base_engine() {
        let scan = scan("(module (memory 1 1))");
        assert!(!select_engine(&config(false, 0), &scan, "app").unwrap());
    }

    #[test]
    fn threads_off_rejects_shared_memory_before_compilation() {
        let scan = scan("(module (memory 1 2 shared))");
        let error = select_engine(&config(false, 64 * 1024 * 1024), &scan, "app").unwrap_err();
        assert!(
            matches!(error, WasmError::ThreadsDisabled { .. }),
            "{error:?}"
        );
    }

    #[test]
    fn threads_off_rejects_atomics_too() {
        let scan = scan(
            r"(module
                 (memory 1 1)
                 (func (result i32) (i32.atomic.load (i32.const 0))))",
        );
        let error = select_engine(&config(false, 64 * 1024 * 1024), &scan, "app").unwrap_err();
        assert!(
            matches!(error, WasmError::ThreadsDisabled { .. }),
            "{error:?}"
        );
    }

    #[test]
    fn atomics_alone_select_the_threaded_engine_without_the_cap() {
        let scan = scan(
            r"(module
                 (memory 1 1)
                 (func (result i32) (i32.atomic.load (i32.const 0))))",
        );
        // A zero shared-memory cap does not affect an artifact with no shared
        // memory; the `threads` grant is only about shared memory.
        assert!(select_engine(&config(true, 0), &scan, "app").unwrap());
    }

    #[test]
    fn shared_memory_at_the_cap_is_accepted_and_one_byte_over_is_rejected() {
        // `(memory 1 2 shared)` = 64 KiB minimum, 128 KiB maximum per
        // instantiation; the component instantiates the module twice.
        let scan = scan(
            r"(component
                 (core module $m (memory 1 2 shared))
                 (core instance $a (instantiate $m))
                 (core instance $b (instantiate $m))
               )",
        );
        assert_eq!(scan.shared_max_bytes, 4 * 65_536);
        assert!(select_engine(&config(true, 4 * 65_536), &scan, "app").unwrap());
        let error = select_engine(&config(true, 4 * 65_536 - 1), &scan, "app").unwrap_err();
        match error {
            WasmError::SharedMemoryLimit { shared, limit, .. } => {
                assert_eq!(shared, 4 * 65_536);
                assert_eq!(limit, 4 * 65_536 - 1);
            }
            other => panic!("expected SharedMemoryLimit, got {other:?}"),
        }
    }

    #[test]
    fn a_zero_cap_rejects_every_shared_memory() {
        let scan = scan("(module (memory 1 1 shared))");
        let error = select_engine(&config(true, 0), &scan, "app").unwrap_err();
        assert!(
            matches!(error, WasmError::SharedMemoryLimit { .. }),
            "{error:?}"
        );
    }

    #[test]
    fn the_descriptor_gate_table() {
        // No shared memory: nothing to gate, whatever the descriptor says.
        assert!(enforce_descriptor("app", false, false, false).is_ok());
        assert!(enforce_descriptor("app", false, true, true).is_ok());
        // Shared memory: declaration and approval are both required.
        assert!(matches!(
            enforce_descriptor("app", true, false, false),
            Err(WasmError::ThreadsNotDeclared { .. })
        ));
        assert!(matches!(
            enforce_descriptor("app", true, true, false),
            Err(WasmError::ThreadsNotApproved { .. })
        ));
        assert!(matches!(
            enforce_descriptor("app", true, false, true),
            Err(WasmError::ThreadsNotDeclared { .. })
        ));
        assert!(enforce_descriptor("app", true, true, true).is_ok());
    }
}
