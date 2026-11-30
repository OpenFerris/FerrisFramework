//! `platform::cache-*`: the process-local, per-app cache.
//!
//! The store is deliberately not a field on [`RealHostApi`]: a fresh host is
//! built per plugin instance, so the cache lives in `host::cache` once per
//! process and is shared across instances of the same app. Every method here is
//! a thin forwarding call; validation and eviction live in the store.

use super::RealHostApi;
use anyhow::Result;

// The `HostApi` contract is async, but the store is in-memory: the forwarding
// methods never await, and the lock is released before returning.
#[allow(clippy::unused_async, clippy::unused_async_trait_impl)]
impl RealHostApi {
    pub(super) async fn cache_get(&self, app: &str, key: &str) -> Result<Option<String>> {
        crate::host::cache_store().get(app, key)
    }

    pub(super) async fn cache_set(
        &self,
        app: &str,
        key: &str,
        value: &str,
        ttl_seconds: Option<u32>,
    ) -> Result<()> {
        crate::host::cache_store().set(app, key, value, ttl_seconds)
    }

    pub(super) async fn cache_delete(&self, app: &str, key: &str) -> Result<bool> {
        crate::host::cache_store().delete(app, key)
    }

    pub(super) async fn cache_clear(&self, app: &str) -> Result<()> {
        crate::host::cache_store().clear(app);
        Ok(())
    }
}
