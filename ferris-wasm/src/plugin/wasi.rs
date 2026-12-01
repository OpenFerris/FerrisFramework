//! Selective WASI linking.
//!
//! Two flavours coexist during the WASIp2 → WASIp3 transition: [`add_selective_wasi`]
//! registers the preview-2 surface a `wasm32-wasip2` guest imports, and
//! [`add_selective_wasi_p3`] registers the preview-3 surface a `wasm32-wasip3`
//! guest imports. The packages carry different versions
//! (`wasi:*@0.2.x` vs `wasi:*@0.3.0`), so a linker may hold both without a
//! conflict; a guest only resolves the ones it actually imports.

use wasmtime_wasi::WasiView;

/// Carrier for the `wasi:io` host traits: their state is the resource table
/// hanging off [`WasiView::ctx`].
struct IoTable;

impl wasmtime::component::HasData for IoTable {
    type Data<'a> = &'a mut wasmtime::component::ResourceTable;
}

/// Register a **selective** set of WASI preview-2 interfaces on `linker`:
/// clocks, random, stdio and environment, plus the filesystem **only** when the
/// guest was mounted on its world — never sockets.
///
/// This replaces `wasmtime_wasi::p2::add_to_linker_sync`, which links the
/// whole preview-2 surface (filesystem reads/writes, TCP/UDP, name lookup).
/// The split is grounded in what a `wasm32-wasip2` `std` guest actually
/// imports — verified empirically with `wasm-tools component wit` on the
/// reference component `test/target/wasm32-wasip2/debug/test.wasm`:
///
/// * **Imported unconditionally by rustc's wasip2 std** (present in the
///   reference guest although it never touches env vars or `process-exit`):
///   `wasi:cli/{environment,exit,stdin,stdout,stderr,terminal-*}` and
///   `wasi:io/{error,poll,streams}` + `wasi:clocks/monotonic-clock`. These
///   cannot be dropped without breaking instantiation of every plugin.
/// * **Imported on demand; kept so guest conveniences keep working:**
///   `wasi:clocks/wall-clock` (`std::time::SystemTime`, chrono) and
///   `wasi:random/{random,insecure,insecure-seed}` (`uuid`, `rand`).
/// * **Conditional:** `wasi:filesystem/{preopens,types}` is linked only when
///   `with_filesystem` is true, i.e. when `HostState::mount_world` actually
///   preopened the app's world. A guest without the `world` capability imports
///   `wasi:filesystem/types` as soon as it touches `std::fs`, and instantiation
///   fails with
///   `component imports instance wasi:filesystem/types@0.2.9, but a matching
///   implementation was not found in the linker` — the fail-closed behaviour
///   this module exists for.
/// * **Removed:** `wasi:sockets/*` (the host owns every socket).
///
/// Everything is linked from the **async** bindings (`p2::bindings`, not
/// `p2::bindings::sync`). The guest exports are async-lifted since 0.5.0, so a
/// host function that awaits is driven by the store's event loop and suspends
/// the guest task; the `sync` flavour would instead wrap every call in
/// `wasmtime_wasi::runtime::in_tokio`, which calls `Handle::block_on` and
/// panics ("cannot start a runtime from within a runtime") on the worker that
/// drives `Store::run_concurrent`.
pub(crate) fn add_selective_wasi<T: WasiView>(
    linker: &mut wasmtime::component::Linker<T>,
    with_filesystem: bool,
) -> wasmtime::Result<()> {
    use wasmtime_wasi::cli::{WasiCli, WasiCliView as _};
    use wasmtime_wasi::clocks::{WasiClocks, WasiClocksView as _};
    use wasmtime_wasi::filesystem::{WasiFilesystem, WasiFilesystemView as _};
    use wasmtime_wasi::p2::bindings::{cli, clocks, filesystem, io, random};
    use wasmtime_wasi::random::{WasiRandom, WasiRandomView as _};

    let l = linker;

    // wasi:clocks — wall-clock backs `SystemTime`, monotonic backs `Instant`
    // and stream subscriptions.
    clocks::wall_clock::add_to_linker::<T, WasiClocks>(l, T::clocks)?;
    clocks::monotonic_clock::add_to_linker::<T, WasiClocks>(l, T::clocks)?;

    // wasi:random — `uuid`/`rand` reach the guest through getrandom.
    random::random::add_to_linker::<T, WasiRandom>(l, T::random)?;
    random::insecure::add_to_linker::<T, WasiRandom>(l, T::random)?;
    random::insecure_seed::add_to_linker::<T, WasiRandom>(l, T::random)?;

    // wasi:cli — stdio plus the `environment`/`exit`/terminal set that the std
    // imports unconditionally (see the doc comment).
    cli::exit::add_to_linker::<T, WasiCli>(l, T::cli)?;
    cli::environment::add_to_linker::<T, WasiCli>(l, T::cli)?;
    cli::stdin::add_to_linker::<T, WasiCli>(l, T::cli)?;
    cli::stdout::add_to_linker::<T, WasiCli>(l, T::cli)?;
    cli::stderr::add_to_linker::<T, WasiCli>(l, T::cli)?;
    cli::terminal_input::add_to_linker::<T, WasiCli>(l, T::cli)?;
    cli::terminal_output::add_to_linker::<T, WasiCli>(l, T::cli)?;
    cli::terminal_stdin::add_to_linker::<T, WasiCli>(l, T::cli)?;
    cli::terminal_stdout::add_to_linker::<T, WasiCli>(l, T::cli)?;
    cli::terminal_stderr::add_to_linker::<T, WasiCli>(l, T::cli)?;

    // wasi:filesystem — only with a mounted world. `preopens` answers the
    // guest's directory list and `types` resolves every open through it, so the
    // preopen is the whole boundary.
    if with_filesystem {
        filesystem::preopens::add_to_linker::<T, WasiFilesystem>(l, T::filesystem)?;
        filesystem::types::add_to_linker::<T, WasiFilesystem>(l, T::filesystem)?;
    }

    // wasi:io — async flavour. `error` comes from `wasmtime-wasi-io`, where the
    // generated bindings' `with: { "wasi:io/error" }` mapping points;
    // poll/streams are re-exported from the async `p2::bindings::io`.
    wasmtime_wasi_io::bindings::wasi::io::error::add_to_linker::<T, IoTable>(l, |t| t.ctx().table)?;
    io::poll::add_to_linker::<T, IoTable>(l, |t| t.ctx().table)?;
    io::streams::add_to_linker::<T, IoTable>(l, |t| t.ctx().table)?;

    Ok(())
}

/// Register a **selective** set of WASI preview-3 (`@0.3.0`) interfaces.
///
/// Clocks, random and the CLI stdio/environment surface go in, plus the
/// filesystem **only** when the guest's world was mounted — never sockets.
///
/// This is the preview-3 counterpart of [`add_selective_wasi`]. It deliberately
/// calls the four per-module functions instead of
/// `wasmtime_wasi::p3::add_to_linker`, which also links `wasi:sockets` and
/// would hand every guest a network the host is supposed to own.
///
/// The split follows what a `wasm32-wasip3` `std` guest imports. Verified on
/// the fixture `tests/fixtures/probe-p3` with `wasm-tools component wit`
/// (0.5.0, rustc 1.100.0):
///
/// * **Always:** `wasi:cli/{environment,exit,types,stdin,stdout,stderr,terminal-*}`
///   and `wasi:clocks/{types,monotonic-clock,system-clock}` — the std runtime
///   and `SystemTime`/`Instant` need them to instantiate.
/// * **On demand:** `wasi:random/random` (`uuid` v4 through getrandom 0.4).
/// * **Conditional:** `wasi:filesystem/{types,preopens}` appears as soon as the
///   guest touches `std::fs`. Linking it only with a mounted world is the
///   fail-closed half of the sandbox: without the preopen there is no
///   implementation in the linker and instantiation is refused.
/// * **Absent:** `wasi:sockets/*` (the host owns every socket) and, unlike
///   preview 2, there is no `wasi:io/{error,poll,streams}` shim at all.
///
/// p3 host functions are all async, so a guest that performs p3 I/O must have
/// **async-lifted** exports (the 0.5.0 contract does) and the call must be
/// driven by tokio — `Store::run_concurrent`/`call_async` — never a blocking
/// executor.
///
/// `with_filesystem` must be `true` exactly when `HostState::mount_world`
/// preopened the app's world; it is the same flag the preview-2 shape takes.
///
/// # Errors
///
/// The interfaces cannot be registered (for example, a duplicate definition).
pub fn add_selective_wasi_p3<T: WasiView + 'static>(
    linker: &mut wasmtime::component::Linker<T>,
    with_filesystem: bool,
) -> wasmtime::Result<()> {
    // wasi:clocks — `SystemTime`, `Instant` and every timeout.
    wasmtime_wasi::p3::clocks::add_to_linker(linker)?;

    // wasi:random — `uuid`/`rand` through getrandom's preview-3 backend.
    wasmtime_wasi::p3::random::add_to_linker(linker)?;

    // wasi:cli — stdio, environment, exit and the terminal set.
    wasmtime_wasi::p3::cli::add_to_linker(linker)?;

    // wasi:filesystem — only with a mounted world. `preopens` answers the
    // guest's directory list and `types` resolves every open through it.
    if with_filesystem {
        wasmtime_wasi::p3::filesystem::add_to_linker(linker)?;
    }

    // wasi:sockets is deliberately absent: the host owns every socket.
    Ok(())
}
