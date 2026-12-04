//! Prepared components: compile each app once, instantiate it many times.
//!
//! A load used to compile the component and then let `Linker::instantiate`
//! redo the import type-check on every call. Both are properties of the
//! **bytes**, not of the instance, so the store keeps the result per app:
//!
//! * the component is parsed and cranelift-compiled once;
//! * an [`InstancePre`] resolves and type-checks every import against the
//!   linker shape the app needs, so a later load only creates a store and an
//!   instance.
//!
//! The entry is keyed by app name and validated by four facts: the SHA-256 of
//! the bytes, the linker shape (a world that appears or disappears changes the
//! WASI surface), the engine the artifact belongs to, and whether that engine
//! is the threaded one. Anything else replaces the entry, so the cache holds at
//! most one component per app. The digest is computed once per load and passed
//! into compilation, and the load-time scan is cached alongside it, so a reload
//! or a recovery with unchanged bytes neither hashes nor rescans the artifact.
//! The bytes are not retained here — [`PluginStore::sources`] already keeps the
//! one copy trap recovery rebuilds from.

use std::sync::Arc;

use sha2::{Digest, Sha256};
use wasmtime::component::{Component, InstancePre};

use crate::error::{Result as FResult, WasmError};
use crate::host_impl::RealHostState;
use crate::runtime::SharedRuntime;
use crate::sandbox::ComponentThreads;

use super::registry::PluginStore;

/// The digest and the load-time scan of one component.
///
/// A reload and a trap recovery need both before they can choose an engine, and
/// both are properties of the bytes. They travel together so the digest is
/// computed once and the scan can be reused from the cached [`PreparedApp`].
pub(super) struct ScannedArtifact {
    pub(super) sha256: [u8; 32],
    pub(super) threads: ComponentThreads,
}

/// One app's component, compiled and link-checked.
pub struct PreparedApp {
    /// SHA-256 of the component bytes this entry was built from.
    sha256: [u8; 32],
    /// What the artifact declared about threads/shared memory.
    ///
    /// Cached here so a reload or a trap recovery with unchanged bytes does not
    /// parse the whole component again just to choose an engine.
    scan: ComponentThreads,
    /// Whether the imports were resolved with the world-mounted linker (the
    /// one that includes `wasi:filesystem`).
    mounted_world: bool,
    /// The artifact required the threaded engine (shared memory or atomics).
    threaded: bool,
    /// The compiled component plus its resolved, type-checked imports.
    instance_pre: InstancePre<RealHostState>,
}

impl PreparedApp {
    /// Compile `bytes` and resolve its imports for the app's linker shape.
    ///
    /// # Errors
    ///
    /// The engine the artifact needs is unavailable, the bytes are not a valid
    /// component for that engine, or the component imports something the chosen
    /// linker does not define (for example, a filesystem import without a
    /// mounted world — the fail-closed half of the sandbox).
    fn compile(
        runtime: &SharedRuntime,
        bytes: &[u8],
        name: &str,
        mounted_world: bool,
        threaded: bool,
        sha256: [u8; 32],
        scan: ComponentThreads,
    ) -> FResult<Self> {
        let engine = runtime.engine_for(threaded)?;
        let component = Component::from_binary(engine, bytes).map_err(|e| {
            tracing::warn!(plugin = %name, error = %e, "component parse/compile failed");
            WasmError::Instantiate {
                name: name.to_string(),
                source: e,
            }
        })?;
        let instance_pre = runtime
            .linker_for(threaded, mounted_world)?
            .instantiate_pre(&component)
            .map_err(|e| WasmError::Instantiate {
                name: name.to_string(),
                source: e,
            })?;
        Ok(Self {
            sha256,
            scan,
            mounted_world,
            threaded,
            instance_pre,
        })
    }

    /// The digest of the bytes this entry was built from.
    pub(super) const fn sha256(&self) -> &[u8; 32] {
        &self.sha256
    }

    /// What the artifact declared about threads and shared memory.
    pub(super) const fn scan(&self) -> &ComponentThreads {
        &self.scan
    }

    /// The compiled form, ready to instantiate into a fresh store.
    pub const fn instance_pre(&self) -> &InstancePre<RealHostState> {
        &self.instance_pre
    }

    /// Whether this entry can serve `bytes` on `engine` for that linker shape.
    ///
    /// The engine identity alone already separates the base and threaded
    /// engines; the explicit `threaded` field makes the intent local to the
    /// cache entry instead of relying on that invariant holding forever.
    fn matches(
        &self,
        sha256: &[u8; 32],
        mounted_world: bool,
        threaded: bool,
        engine: &wasmtime::Engine,
    ) -> bool {
        self.sha256 == *sha256
            && self.mounted_world == mounted_world
            && self.threaded == threaded
            && wasmtime::Engine::same(self.instance_pre.engine(), engine)
    }
}

impl PluginStore {
    /// The prepared form of `bytes` for the app `name`.
    ///
    /// Returns the cached entry when the bytes, the linker shape and the engine
    /// all match; otherwise compiles, replaces the app's entry and returns the
    /// new one. Lock scope: the lookup and the insert take the map lock, the
    /// compilation does not, so one app's long compile does not block another
    /// app's cache hit.
    ///
    /// # Errors
    ///
    /// The component does not compile or its imports do not satisfy the linker.
    pub(super) fn prepared(
        &self,
        bytes: &[u8],
        name: &str,
        mounted_world: bool,
        threaded: bool,
        sha256: [u8; 32],
        scan: ComponentThreads,
    ) -> FResult<Arc<PreparedApp>> {
        let engine = self.runtime.engine_for(threaded)?;
        if let Some(entry) = self.prepared_entry(name)
            && entry.matches(&sha256, mounted_world, threaded, engine)
        {
            return Ok(entry);
        }
        let entry = Arc::new(PreparedApp::compile(
            &self.runtime,
            bytes,
            name,
            mounted_world,
            threaded,
            sha256,
            scan,
        )?);
        self.compilations
            .fetch_add(1, std::sync::atomic::Ordering::Relaxed);
        self.prepared
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .insert(name.to_string(), entry.clone());
        Ok(entry)
    }

    /// The digest of `bytes` and the artifact scan for `name`.
    ///
    /// The digest is computed once here and passed through compilation, so a
    /// load no longer hashes the artifact twice. The scan is read from the
    /// cached [`PreparedApp`] when the bytes are unchanged, so a reload or a
    /// trap recovery does not parse the component again; new bytes are scanned
    /// before anything is compiled, exactly as before.
    ///
    /// # Errors
    ///
    /// The bytes are not a valid component or declare an unbounded/oversized
    /// shared memory (the typed [`crate::WasmError::SharedMemoryScan`]).
    pub(super) fn scan_artifact(&self, bytes: &[u8], name: &str) -> FResult<ScannedArtifact> {
        let sha256: [u8; 32] = Sha256::digest(bytes).into();
        if let Some(entry) = self.prepared_entry(name)
            && entry.sha256() == &sha256
        {
            return Ok(ScannedArtifact {
                sha256,
                threads: entry.scan().clone(),
            });
        }
        let threads = crate::sandbox::scan_component(bytes).map_err(|source| {
            crate::WasmError::SharedMemoryScan {
                name: name.to_string(),
                source,
            }
        })?;
        Ok(ScannedArtifact { sha256, threads })
    }

    /// The cached entry for `name`, if any (without validating it).
    fn prepared_entry(&self, name: &str) -> Option<Arc<PreparedApp>> {
        self.prepared
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .get(name)
            .cloned()
    }

    /// Forget the prepared component of an app that is no longer loaded.
    ///
    /// [`Self::unload`] is the only caller: reloads keep their entry on purpose,
    /// because reusing it is the whole point.
    pub(super) fn forget_prepared(&self, name: &str) {
        self.prepared
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .remove(name);
    }

    /// Number of component **compilations** this store performed.
    ///
    /// Instantiating a cached component does not increment it, which is how the
    /// tests prove that a reload or a trap recovery reused the prepared entry.
    #[cfg(test)]
    pub(super) fn compilations(&self) -> u64 {
        self.compilations.load(std::sync::atomic::Ordering::Relaxed)
    }
}
