//! Publishing a component: load, wire, then swap.

use std::sync::Arc;

use anyhow::Result;

use super::registry::PluginStore;
use crate::PluginPool;

impl PluginStore {
    /// Load a `*.wasm` component and atomically replace the current plugin.
    ///
    /// On failure the previous plugin is kept and the error returned. Returns
    /// the fresh plugin on success.
    ///
    /// # Errors
    ///
    /// Returns an error when the component fails to parse, compile, or
    /// instantiate (the previous plugin stays loaded).
    pub async fn swap_load(&self, path: impl AsRef<std::path::Path>) -> Result<Arc<PluginPool>> {
        let bytes = std::fs::read(&path)?;
        // One path for both loads: a store that knows its worlds root must not
        // lose it on the name-less convenience constructor.
        self.swap_load_bytes(&bytes, "plugin").await
    }

    /// Load a component with a specific plugin name (used by `ferris dev`).
    ///
    /// # Errors
    ///
    /// Returns an error when the file cannot be read or the component fails to
    /// compile/instantiate.
    pub async fn swap_load_with_name(
        &self,
        path: impl AsRef<std::path::Path>,
        name: &str,
    ) -> Result<Arc<PluginPool>> {
        let bytes = std::fs::read(&path)?;
        self.swap_load_bytes(&bytes, name).await
    }

    /// Load a component already in memory and atomically replace the current
    /// plugin, without touching the theme/workspace/UI registries or the engine
    /// hooks.
    ///
    /// Hot reloads want [`Self::swap_load_and_wire`] instead.
    ///
    /// On failure the previous plugin is kept and the error returned. Returns
    /// the fresh plugin on success.
    ///
    /// # Errors
    ///
    /// Returns an error when the component fails to compile or instantiate.
    pub async fn swap_load_bytes(&self, bytes: &[u8], name: &str) -> Result<Arc<PluginPool>> {
        self.remember(bytes, name);
        let plugin = self.compile(bytes, name).await?;
        self.swap(plugin.clone());
        Ok(plugin)
    }

    /// [`Self::swap_load_bytes`] without copying the component: the caller's
    /// buffer becomes the retained `Arc<[u8]>` recovery rebuilds from.
    ///
    /// # Errors
    ///
    /// Returns an error when the component fails to compile or instantiate.
    pub async fn swap_load_bytes_owned(
        &self,
        bytes: Vec<u8>,
        name: &str,
    ) -> Result<Arc<PluginPool>> {
        let bytes: Arc<[u8]> = Arc::from(bytes);
        self.remember_arc(bytes.clone(), name);
        let plugin = self.compile(&bytes, name).await?;
        self.swap(plugin.clone());
        Ok(plugin)
    }

    /// Compile + instantiate a component without publishing it.
    ///
    /// The boot loader uses this to read every app's `describe()` (and its
    /// `requires-app` declarations) before deciding the load order: the component exists in
    /// memory but is not in the registry, not wired and not serving, so an app
    /// can never observe a dependency that has not been published first. Pair it
    /// with [`Self::publish_component`] in dependency order.
    ///
    /// # Errors
    ///
    /// The component fails to compile or instantiate.
    pub async fn preload_component(&self, bytes: &[u8], name: &str) -> Result<Arc<PluginPool>> {
        self.remember(bytes, name);
        self.compile(bytes, name).await
    }

    /// [`Self::preload_component`] without copying the component.
    ///
    /// # Errors
    ///
    /// The component fails to compile or instantiate.
    pub async fn preload_component_owned(
        &self,
        bytes: Vec<u8>,
        name: &str,
    ) -> Result<Arc<PluginPool>> {
        let bytes: Arc<[u8]> = Arc::from(bytes);
        self.remember_arc(bytes.clone(), name);
        self.compile(&bytes, name).await
    }

    /// Wire and publish a component already built by
    /// [`Self::preload_component`].
    ///
    /// Wiring installs the app's runtime registries and lifecycle hooks
    /// **before** the swap, so no request reaches a plugin whose surface is not
    /// registered. A failure leaves every previously published app serving.
    ///
    /// # Errors
    ///
    /// Wiring fails (`describe()` traps or a registry refuses a declaration).
    pub async fn publish_component(self: &Arc<Self>, plugin: &Arc<PluginPool>) -> Result<()> {
        self.wire_events_of(plugin).await?;
        self.swap(plugin.clone());
        // Start the drainer once an app is published: a row for an app that is
        // not loaded yet waits in the outbox instead of being tombstoned during
        // boot. Its first query waits for the caller's `DocType` registration
        // (`register_app_doctypes` opens the gate); a row that appears earlier
        // is durable and loses nothing by waiting.
        self.start_drainer();
        Ok(())
    }

    /// Compile a component, wire what it declares, and only then publish it.
    ///
    /// On any failure the previously loaded plugin stays in place and is the one
    /// serving requests. This is the path every hot reload takes: swapping first
    /// and wiring afterwards left a window where the new component was live but
    /// its runtime registries were not installed.
    ///
    /// # Errors
    ///
    /// Returns an error when the component fails to compile or wire.
    pub async fn swap_load_and_wire(
        self: &Arc<Self>,
        bytes: &[u8],
        name: &str,
    ) -> Result<Arc<PluginPool>> {
        self.remember(bytes, name);
        let plugin = self.compile(bytes, name).await?;
        self.wire_events_of(&plugin).await?;
        self.swap(plugin.clone());
        self.start_drainer();
        Ok(plugin)
    }

    /// [`Self::swap_load_and_wire`] without copying the component: the read
    /// buffer stays as the retained `Arc<[u8]>` trap recovery rebuilds from.
    ///
    /// # Errors
    ///
    /// Returns an error when the component fails to compile or wire.
    pub async fn swap_load_and_wire_owned(
        self: &Arc<Self>,
        bytes: Vec<u8>,
        name: &str,
    ) -> Result<Arc<PluginPool>> {
        let bytes: Arc<[u8]> = Arc::from(bytes);
        self.remember_arc(bytes.clone(), name);
        let plugin = self.compile(&bytes, name).await?;
        self.wire_events_of(&plugin).await?;
        self.swap(plugin.clone());
        self.start_drainer();
        Ok(plugin)
    }
}
