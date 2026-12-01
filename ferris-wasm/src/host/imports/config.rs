//! `config` import bridge: the app's own non-secret configuration keys.
//!
//! `secret` keys are operator-owned: the host resolves them itself (TLS
//! material, route capability tokens) and the guest can neither read nor write
//! one. The app keeps its own secrets in `/world/secrets`.

use crate::ferris::framework::types::Error as WitError;
use crate::host::{Capability, HostState};

use super::{classify, with_state};

impl crate::ferris::framework::config::Host for HostState {}

impl<T> crate::ferris::framework::config::HostWithStore<T>
    for wasmtime::component::HasSelf<HostState>
where
    T: 'static,
{
    async fn get(
        accessor: &wasmtime::component::Accessor<T, Self>,
        key: String,
    ) -> Result<Option<String>, WitError> {
        let call = with_state(accessor, |state| {
            state.require(Capability::Config)?;
            if state.is_secret_config_key(&key) {
                return Err(WitError::PermissionDenied(format!(
                    "config key `{key}` is `secret`: store the app's own secrets in /world/secrets"
                )));
            }
            Ok(state.call())
        })?;
        classify(call.api().config_get(call.plugin(), &key).await)
    }

    async fn set(
        accessor: &wasmtime::component::Accessor<T, Self>,
        key: String,
        value: String,
    ) -> Result<(), WitError> {
        let call = with_state(accessor, |state| {
            state.require(Capability::Config)?;
            if state.is_secret_config_key(&key) {
                return Err(WitError::PermissionDenied(format!(
                    "config key `{key}` is `secret`: the guest cannot write operator-owned material"
                )));
            }
            Ok(state.call())
        })?;
        classify(call.api().config_set(call.plugin(), &key, &value).await)
    }

    async fn list(
        accessor: &wasmtime::component::Accessor<T, Self>,
    ) -> Result<Vec<String>, WitError> {
        let call = with_state(accessor, |state| {
            state.require(Capability::Config)?;
            Ok(state.call())
        })?;
        classify(call.api().config_list(call.plugin()).await)
    }

    async fn delete(
        accessor: &wasmtime::component::Accessor<T, Self>,
        key: String,
    ) -> Result<(), WitError> {
        let call = with_state(accessor, |state| {
            state.require(Capability::Config)?;
            if state.is_secret_config_key(&key) {
                return Err(WitError::PermissionDenied(format!(
                    "config key `{key}` is `secret`: the guest cannot delete operator-owned material"
                )));
            }
            Ok(state.call())
        })?;
        classify(call.api().config_delete(call.plugin(), &key).await)
    }
}
