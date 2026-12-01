//! The shared component linkers: one bank per runtime, one shape per world.
//!
//! `FerrisApp::add_to_linker` and [`add_selective_wasi`] register the whole
//! host surface (the Ferris imports plus the selective WASI preview-2 set). That
//! work depends on the engine, never on the store, so it is wasteful to repeat
//! it for every plugin: a `wasmtime::component::Linker` is immutable once
//! configured and cheap to clone.
//!
//! The bank holds **two** shapes because the WASI surface is a function of the
//! guest's sandbox: `wasi:filesystem` is linked only when the app's world was
//! mounted (`add_selective_wasi(linker, true)`). A guest that imports the
//! filesystem without a world must fail to link — that is the fail-closed half
//! of the sandbox, and reusing the world shape for it would silently open the
//! filesystem to an app that was never mounted.

use crate::FerrisApp;
use crate::host_impl::RealHostState;
use crate::plugin::wasi::add_selective_wasi;
use wasmtime::component::{self, Linker};

/// Both linker shapes a component can need, built once against one engine.
pub struct LinkerBank {
    world: Linker<RealHostState>,
    no_world: Linker<RealHostState>,
}

impl LinkerBank {
    /// Register both shapes against `engine`.
    ///
    /// # Errors
    ///
    /// The host surface cannot be registered (for example, the same import is
    /// defined twice). That is a programming error, but it is surfaced instead
    /// of panicking, and it fails the runtime that owns the bank.
    pub fn new(engine: &wasmtime::Engine) -> wasmtime::Result<Self> {
        Ok(Self {
            world: shape(engine, true)?,
            no_world: shape(engine, false)?,
        })
    }

    /// The linker for an instance whose world was (`true`) or was not (`false`)
    /// mounted.
    ///
    /// Cloning shares the registered definitions; it does not re-run the
    /// registrations.
    pub fn for_world(&self, mounted_world: bool) -> Linker<RealHostState> {
        if mounted_world {
            self.world.clone()
        } else {
            self.no_world.clone()
        }
    }
}

/// One fully configured linker shape.
fn shape(
    engine: &wasmtime::Engine,
    mounted_world: bool,
) -> wasmtime::Result<Linker<RealHostState>> {
    let mut linker = Linker::new(engine);
    FerrisApp::add_to_linker::<_, component::HasSelf<RealHostState>>(&mut linker, |data| data)?;
    add_selective_wasi(&mut linker, mounted_world)?;
    Ok(linker)
}
