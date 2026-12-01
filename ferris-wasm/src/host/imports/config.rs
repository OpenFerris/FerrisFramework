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
        classify(self.api().config_get(&self.plugin_name, &key).await)
    }

    async fn set(&mut self, key: String, value: String) -> Result<(), WitError> {
        self.require(Capability::Config)?;
        if self.is_secret_config_key(&key) {
            return Err(WitError::PermissionDenied(format!(
                "config key `{key}` is `secret`: the guest cannot write operator-owned material"
            )));
        }
        classify(self.api().config_set(&self.plugin_name, &key, &value).await)
    }

    async fn list(&mut self) -> Result<Vec<String>, WitError> {
        self.require(Capability::Config)?;
        classify(self.api().config_list(&self.plugin_name).await)
    }

    async fn delete(&mut self, key: String) -> Result<(), WitError> {
        self.require(Capability::Config)?;
        if self.is_secret_config_key(&key) {
            return Err(WitError::PermissionDenied(format!(
                "config key `{key}` is `secret`: the guest cannot delete operator-owned material"
            )));
        }
        classify(self.api().config_delete(&self.plugin_name, &key).await)
    }
}
