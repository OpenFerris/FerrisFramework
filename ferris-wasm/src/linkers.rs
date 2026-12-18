//! The shared component linkers: one bank per runtime, one shape per world.
//!
//! `FerrisApp::add_to_linker`, [`add_selective_wasi`] and
//! [`add_selective_wasi_p3`] register the whole host surface (the Ferris imports
//! plus the selective WASI preview-2 and preview-3 sets). That work depends on
//! the engine, never on the store, so it is wasteful to repeat it for every
//! plugin: a `wasmtime::component::Linker` is immutable once configured and
//! cheap to clone.
//!
//! The bank holds **two** shapes because the WASI surface is a function of the
//! guest's sandbox: `wasi:filesystem` is linked only when the app's world was
//! mounted (`add_selective_wasi(linker, true)` and
//! `add_selective_wasi_p3(linker, true)`). A guest that imports the filesystem
//! without a world must fail to link — that is the fail-closed half of the
//! sandbox, and reusing the world shape for it would silently open the
//! filesystem to an app that was never mounted.
//!
//! Both WASI flavours are registered on the same linker. They live in different
//! package versions (`wasi:*@0.2.x` and `wasi:*@0.3.0`), so they do not collide
//! and a `wasm32-wasip2` and a `wasm32-wasip3` guest can share one `LinkerBank`;
//! each component resolves only the imports it actually carries. p3 sockets are
//! deliberately absent from both shapes (the host owns every socket).

use crate::FerrisApp;
use crate::host_impl::RealHostState;
use crate::plugin::wasi::{add_selective_wasi, add_selective_wasi_p3};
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
    // The WIT imports are `async func`, so the generated linker asks for a
    // `HostWithStore` projection instead of a plain `Host` on the store data:
    // every import bridge implements it for `HasSelf<RealHostState>`, the
    // projection that hands the accessor the store's own data.
    FerrisApp::add_to_linker::<_, component::HasSelf<RealHostState>>(&mut linker, |data| data)?;
    // Both flavours share this linker; their package versions differ, so a
    // wasip2 and a wasip3 guest resolve their own surface and nothing else.
    add_selective_wasi(&mut linker, mounted_world)?;
    add_selective_wasi_p3(&mut linker, mounted_world)?;
    Ok(linker)
}
