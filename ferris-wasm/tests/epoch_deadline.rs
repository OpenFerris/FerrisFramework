#![allow(unused_crate_dependencies)]

//! §C4 regression, host side: the CPU cap is real.
//!
//! `PluginStore::new` starts the epoch clock when interrupts are enabled, and
//! the host arms an epoch deadline around every plugin call. A guest that never
//! returns must therefore trap once the clock advances the shared engine's
//! epoch — it completes (and this test fails) only when no clock is running.
//!
//! Moved here from `ferris-server`, whose test needed `wasmtime` for the guest
//! it spans: the accessor stays crate-internal and the server keeps only the
//! boot-seam assertion (`start_plugin_clock` is a no-op) without the dependency.

use std::sync::Arc;

use ferris_wasm::{PluginStore, RuntimeConfig, SharedRuntime};

#[tokio::test]
async fn a_live_epoch_clock_interrupts_a_runaway_guest() {
    let runtime = Arc::new(
        SharedRuntime::new(RuntimeConfig {
            enable_epoch_interrupts: true,
            // A 1 ms tick keeps the trap fast without racing the guest.
            epoch_increment_ms: 1,
            ..Default::default()
        })
        .unwrap(),
    );
    // Building the store starts the clock (the CLI preload path).
    let store = PluginStore::new(
        runtime.clone(),
        ferris_db::memory_db().await.expect("memory db"),
    );
    assert!(
        store.start_epoch_clock().is_none(),
        "a store created with interrupts on already has its clock"
    );

    // A guest that never returns, under the same deadline the host arms on
    // every plugin call. The clock keeps bumping the engine's epoch from this
    // tokio runtime while the guest spins on a worker thread, so the deadline
    // fires and the call traps instead of hanging the worker.
    let spin = wat::parse_str(
        r#"(module
            (func $busy nop)
            (func (export "spin")
                (loop (call $busy) (br 0))))"#,
    )
    .expect("sample wat");
    // `engine_for(false)` is the shared base engine; the clock ticks exactly it.
    let engine = runtime.engine_for(false).expect("base engine").clone();
    let module = wasmtime::Module::new(&engine, spin).expect("compile spin");

    let (tx, rx) = tokio::sync::oneshot::channel();
    std::thread::spawn(move || {
        let mut store = wasmtime::Store::new(&engine, ());
        store.set_epoch_deadline(1);
        let linker = wasmtime::Linker::new(&engine);
        let instance = linker
            .instantiate(&mut store, &module)
            .expect("instantiate spin");
        let spin = instance
            .get_typed_func::<(), ()>(&mut store, "spin")
            .expect("typed func");
        let _ = tx.send(spin.call(&mut store, ()));
    });

    match tokio::time::timeout(std::time::Duration::from_secs(10), rx).await {
        Ok(Ok(Err(_))) => {}
        Ok(Ok(Ok(()))) => {
            panic!("C4 regression: the runaway guest completed without being interrupted")
        }
        Ok(Err(_)) => panic!("spin thread ended without reporting"),
        Err(_) => {
            panic!("C4 regression: the runaway guest is still running — no live epoch clock")
        }
    }
}
