//! `config` import bridge: the app's own non-secret configuration keys.
//!
//! `secret` keys are operator-owned: the host resolves them itself (TLS
//! material, route capability tokens) and the guest can neither read nor write
//! one. The app keeps its own secrets in `/world/secrets`.

use crate::ferris::framework::types::Error as WitError;
use crate::host::{Capability, HostState};

use super::classify;

impl crate::ferris::framework::config::Host for HostState {
    async fn get(&mut self, key: String) -> Result<Option<String>, WitError> {
        self.require(Capability::Config)?;
        if self.is_secret_config_key(&key) {
            return Err(WitError::PermissionDenied(format!(
                "config key `{key}` is `secret`: store the app's own secrets in /world/secrets"
            )));
        }
        let plugin = self.plugin_name.clone();
        classify(self.api().config_get(&plugin, &key).await)
    }

    async fn set(&mut self, key: String, value: String) -> Result<(), WitError> {
        self.require(Capability::Config)?;
        if self.is_secret_config_key(&key) {
            return Err(WitError::PermissionDenied(format!(
                "config key `{key}` is `secret`: the guest cannot write operator-owned material"
            )));
        }
        let plugin = self.plugin_name.clone();
        classify(self.api().config_set(&plugin, &key, &value).await)
    }

    async fn list(&mut self) -> Result<Vec<String>, WitError> {
        self.require(Capability::Config)?;
        let plugin = self.plugin_name.clone();
        classify(self.api().config_list(&plugin).await)
    }

    async fn delete(&mut self, key: String) -> Result<(), WitError> {
        self.require(Capability::Config)?;
        if self.is_secret_config_key(&key) {
            return Err(WitError::PermissionDenied(format!(
                "config key `{key}` is `secret`: the guest cannot delete operator-owned material"
            )));
        }
        let plugin = self.plugin_name.clone();
        classify(self.api().config_delete(&plugin, &key).await)
    }
}
