//! `cache` import bridge: the calling app's process-local, ephemeral cache.
//!
//! The cache is ungated on purpose: every app has it, and its boundary is the
//! app namespace plus the store's hard limits, not an operator grant.

use crate::ferris::framework::types::Error as WitError;
use crate::host::HostState;

use super::classify;

impl crate::ferris::framework::cache::Host for HostState {
    async fn get(&mut self, key: String) -> Result<Option<String>, WitError> {
        classify(self.api().cache_get(&self.plugin_name, &key).await)
    }

    async fn set(
        &mut self,
        key: String,
        value: String,
        ttl_seconds: Option<u32>,
    ) -> Result<(), WitError> {
        classify(
            self.api()
                .cache_set(&self.plugin_name, &key, &value, ttl_seconds)
                .await,
        )
    }

    async fn delete(&mut self, key: String) -> Result<bool, WitError> {
        classify(self.api().cache_delete(&self.plugin_name, &key).await)
    }

    async fn clear(&mut self) -> Result<(), WitError> {
        classify(self.api().cache_clear(&self.plugin_name).await)
    }
}
