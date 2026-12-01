//! `cache` import bridge: the calling app's process-local, ephemeral cache.
//!
//! The cache is ungated on purpose: every app has it, and its boundary is the
//! app namespace plus the store's hard limits, not an operator grant.

use crate::ferris::framework::types::Error as WitError;
use crate::host::HostState;

use super::block_on;

impl crate::ferris::framework::cache::Host for HostState {
    fn get(&mut self, key: String) -> Result<Option<String>, WitError> {
        let app = self.plugin_name.clone();
        block_on(async { self.api().cache_get(&app, &key).await })
    }

    fn set(
        &mut self,
        key: String,
        value: String,
        ttl_seconds: Option<u32>,
    ) -> Result<(), WitError> {
        let app = self.plugin_name.clone();
        block_on(async { self.api().cache_set(&app, &key, &value, ttl_seconds).await })
    }

    fn delete(&mut self, key: String) -> Result<bool, WitError> {
        let app = self.plugin_name.clone();
        block_on(async { self.api().cache_delete(&app, &key).await })
    }

    fn clear(&mut self) -> Result<(), WitError> {
        let app = self.plugin_name.clone();
        block_on(async { self.api().cache_clear(&app).await })
    }
}
