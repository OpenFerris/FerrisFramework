#![allow(unused_crate_dependencies)]

//! Ambient-identity scope regression (R2).
//!
//! The identity a call binds — `platform.current-user`, certificate service
//! mode and the request context — is per-instance host state. `doctype-event`
//! used to bind the event's user and never clear it, so the next export that
//! binds no identity (`ui-asset`, `describe`, a queued event) ran as the
//! previous caller. The `probe-ok` fixture answers the ambient user id at
//! `/plugins/{name}/asset/current-user` through `platform.current_user`, which
//! is exactly the read that leaked.
//!
//! The fixture is built on demand:
//!
//! ```sh
//! cargo build --target wasm32-wasip2 --manifest-path ferris-wasm/tests/fixtures/probe-ok/Cargo.toml
//! ```
//!
//! and the test skips — loudly, on stdout — when the component is absent.

use std::path::{Path, PathBuf};

use ferris_auth::User;
use ferris_core::{DatabaseConfig, DatabaseType, SslMode};
use ferris_db::create_pool;
use ferris_wasm::{PluginStore, RuntimeConfig, SharedRuntime};

async fn store() -> PluginStore {
    let runtime = std::sync::Arc::new(
        SharedRuntime::new(RuntimeConfig {
            enable_epoch_interrupts: false,
            ..Default::default()
        })
        .expect("SharedRuntime"),
    );
    let pool = create_pool(&DatabaseConfig {
        r#type: DatabaseType::SQLite,
        host: "localhost".into(),
        port: 0,
        name: ":memory:".into(),
        user: String::new(),
        password: String::new(),
        max_connections: 5,
        min_connections: 1,
        connect_timeout_secs: 5,
        idle_timeout_secs: 300,
        max_lifetime_secs: 3600,
        ssl_mode: SslMode::Disable,
        schema: None,
    })
    .await
    .expect("in-memory sqlite pool");
    PluginStore::new(runtime, pool)
}

fn probe_ok() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("tests/fixtures/probe-ok/target/wasm32-wasip2/debug/probe_ok.wasm")
}

/// The guest's `platform.current-user` id, read through `ui_asset`.
async fn current_user(store: &PluginStore) -> String {
    // The asset export binds no identity, which is the path under test; the
    // guest call is a plain future now, so it is simply awaited.
    let bytes = store
        .ui_asset("probe", "current-user")
        .await
        .expect("the probe answers current-user");
    String::from_utf8(bytes).expect("the user id is UTF-8")
}

/// R2: an event bound as user A must not survive into the next export.
///
/// Before the fix `on_doctype_event` only bound the user and left it on the
/// instance: `ui_asset` then answered `alice@example` for every later caller.
#[tokio::test(flavor = "multi_thread")]
async fn a_doctype_event_does_not_leak_its_identity_into_ui_asset() {
    let path = probe_ok();
    if !path.exists() {
        eprintln!(
            "SKIPPED: cargo build --target wasm32-wasip2 --manifest-path ferris-wasm/tests/fixtures/probe-ok/Cargo.toml"
        );
        return;
    }
    let store = store().await;
    store
        .swap_load_with_name(&path, "probe")
        .await
        .expect("probe-ok must instantiate");

    // Anonymous baseline (`User::guest()` is the honest anonymous answer).
    assert_eq!(
        current_user(&store).await,
        "guest",
        "a fresh instance is anonymous"
    );

    let mut alice = User::guest();
    alice.id = "alice@example".to_string();
    alice.username = Some("alice@example".to_string());
    alice.email = "alice@example".to_string();

    store
        .on_doctype_event("created", "Probe", "P-1", "{}", Some(alice))
        .await
        .expect("the probe accepts the event");

    assert_eq!(
        current_user(&store).await,
        "guest",
        "the doctype-event identity must not leak into ui_asset"
    );
}

/// The same guarantee for the call that *is* allowed to bind an identity: the
/// export after a user-bound request starts anonymous again.
#[tokio::test(flavor = "multi_thread")]
async fn a_user_bound_request_does_not_leak_its_identity_either() {
    let path = probe_ok();
    if !path.exists() {
        eprintln!(
            "SKIPPED: cargo build --target wasm32-wasip2 --manifest-path ferris-wasm/tests/fixtures/probe-ok/Cargo.toml"
        );
        return;
    }
    let store = store().await;
    store
        .swap_load_with_name(&path, "probe")
        .await
        .expect("probe-ok must instantiate");

    let mut alice = User::guest();
    alice.id = "alice@example".to_string();
    alice.username = Some("alice@example".to_string());
    alice.email = "alice@example".to_string();

    store
        .handle_request_as(
            "probe",
            &ferris_wasm::Request {
                method: "GET".to_string(),
                path: "/echo".to_string(),
                query: String::new(),
                headers: vec![],
                body: vec![],
                client_identity: None,
            },
            Some(alice),
        )
        .await
        .expect("the request answers");

    assert_eq!(
        current_user(&store).await,
        "guest",
        "the request identity must not leak into the next export"
    );
}
