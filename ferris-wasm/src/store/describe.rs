//! Reading what the loaded apps declare: `describe`, its JSON projection and
//! the API method list.

use std::sync::Arc;

use anyhow::Result;

use super::registry::PluginStore;
use crate::descriptor::{self, MethodSpec};
use crate::ferris::framework::descriptor::Descriptor;

impl PluginStore {
    /// What the loaded app advertises (`describe`), as the typed WIT
    /// `descriptor` record — the same values `handle-request`/the registries
    /// consume.
    ///
    /// # Errors
    ///
    /// Returns an error when no plugin is loaded or the guest's `describe`
    /// call fails.
    pub async fn describe(&self) -> Result<Descriptor> {
        let Some(plugin) = self.loaded() else {
            anyhow::bail!("no plugin loaded");
        };
        self.describe_of(plugin.name()).await
    }

    /// `describe()` of the app registered under `name` (SRV17).
    ///
    /// Served from the app pool's cached description, so a `/plugins/{name}`
    /// read or an API method call only re-enters the guest when the app has
    /// not described itself yet — once for the whole pool, not once per
    /// instance.
    ///
    /// # Errors
    ///
    /// Returns an error when no app is registered under `name` or its
    /// `describe()` call fails.
    pub async fn describe_of(&self, name: &str) -> Result<Descriptor> {
        let Some(plugin) = self.get(name) else {
            return self
                .descriptors
                .read()
                .get(name)
                .cloned()
                .ok_or_else(|| anyhow::anyhow!("plugin `{name}` is not loaded"));
        };
        let res = plugin
            .descriptor()
            .await
            .map(|descriptor| (*descriptor).clone());
        let described = self
            .guard_trap(res, name)
            .await
            .map_err(anyhow::Error::from)?;
        self.cache_descriptor(name, described.clone());
        Ok(described)
    }

    /// The `describe` descriptor projected onto the stable JSON surface the
    /// dev endpoint `/plugins/{name}` serves. Built host-side from the typed
    /// record — not by echoing the guest's payload back.
    ///
    /// # Errors
    ///
    /// Returns an error when no plugin is loaded, the guest's `describe` call
    /// fails, or the projection cannot be serialized.
    pub async fn describe_json(&self) -> Result<String> {
        let described = self.describe().await?;
        serde_json::to_string(&descriptor::DescriptorJson::from(&described))
            .map_err(|e| anyhow::anyhow!("failed to serialize describe() projection: {e}"))
    }

    /// `describe_json()` of the app registered under `name` (SRV17).
    ///
    /// # Errors
    ///
    /// Returns an error when no app is registered under `name` or its
    /// `describe()` call fails.
    pub async fn describe_json_for(&self, name: &str) -> Result<String> {
        let described = self.describe_of(name).await?;
        let json = descriptor::DescriptorJson::from(&described);
        let json = match self.host_definitions_of(name) {
            Some(definitions) => json.with_host_definitions(&definitions),
            None => json,
        };
        serde_json::to_string(&json)
            .map_err(|e| anyhow::anyhow!("failed to serialize describe() projection: {e}"))
    }

    /// The API methods the loaded app declares in `describe()`, ready for the
    /// host to register on `/api/method/<name>`.
    ///
    /// # Errors
    ///
    /// Returns an error when no plugin is loaded or the guest's `describe`
    /// call fails.
    pub async fn methods(&self) -> Result<Vec<MethodSpec>> {
        let Some(plugin) = self.loaded() else {
            anyhow::bail!("no plugin loaded");
        };
        self.methods_for(plugin.name()).await
    }

    /// The network surface the loaded app declared: routes, capabilities, the
    /// default auth and the HTTP/TLS policy, as stored when `describe()` last
    /// succeeded.
    ///
    /// Nothing here binds anything — the server mounts what this returns — and
    /// a plugin that has not described itself yet yields an error instead of an
    /// empty surface, so a router cannot silently mount nothing.
    ///
    /// # Errors
    ///
    /// Returns an error when no plugin is loaded or it has not described itself.
    pub fn network(&self) -> Result<crate::descriptor::NetworkSpec> {
        let Some(plugin) = self.loaded() else {
            anyhow::bail!("no plugin loaded");
        };
        self.network_for(plugin.name())
    }

    /// [`network`](Self::network) of the app registered under `name`.
    ///
    /// # Errors
    ///
    /// Returns an error when no app is registered under `name` or it has not
    /// described itself yet.
    pub fn network_for(&self, name: &str) -> Result<crate::descriptor::NetworkSpec> {
        let Some(plugin) = self.get(name) else {
            anyhow::bail!("plugin `{name}` is not loaded");
        };
        let mut network = plugin
            .network()
            .ok_or_else(|| anyhow::anyhow!("plugin `{name}` has not described itself yet"))?;
        if let Some(definitions) = self.host_definitions_of(name) {
            network = network.with_routes(definitions.routes.clone());
        }
        Ok(network)
    }

    /// The API methods the app registered under `name` declares (SRV17).
    ///
    /// Served from the pool's cached description; only the first read on a
    /// fresh app enters the guest.
    ///
    /// # Errors
    ///
    /// Returns an error when no app is registered under `name` or the guest's
    /// `describe()` call fails.
    pub async fn methods_for(&self, name: &str) -> Result<Vec<MethodSpec>> {
        Ok(self.method_specs_for(name).await?.to_vec())
    }

    /// The app's declared API methods as the cached `Arc` slice, without the
    /// per-call deep clone [`Self::methods_for`] performs.
    ///
    /// The `/api/method` handler runs this on every call just to confirm the
    /// method is still declared; both it and boot registration only need to
    /// read the specs, so they borrow the pool's cache instead of rebuilding a
    /// vector of every method.
    ///
    /// # Errors
    ///
    /// Returns an error when no app is registered under `name` or the guest's
    /// `describe()` call fails.
    pub async fn method_specs_for(&self, name: &str) -> Result<Arc<[MethodSpec]>> {
        let Some(plugin) = self.get(name) else {
            anyhow::bail!("plugin `{name}` is not loaded");
        };
        if let Some(definitions) = self.host_definitions_of(name) {
            return Ok(definitions.methods.clone().into());
        }
        let res = plugin.methods_cached().await;
        self.guard_trap(res, name)
            .await
            .map_err(anyhow::Error::from)
    }
}
