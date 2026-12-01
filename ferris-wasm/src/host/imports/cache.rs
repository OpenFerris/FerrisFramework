//! `cache` import bridge: the calling app's process-local, ephemeral cache.
//!
//! The cache is ungated on purpose: every app has it, and its boundary is the
//! app namespace plus the store's hard limits, not an operator grant.

use crate::ferris::framework::types::Error as WitError;
use crate::host::HostState;

use super::{classify, with_state};

impl crate::ferris::framework::cache::Host for HostState {}

impl<T> crate::ferris::framework::cache::HostWithStore<T>
    for wasmtime::component::HasSelf<HostState>
where
    T: 'static,
{
    async fn get(
        accessor: &wasmtime::component::Accessor<T, Self>,
        key: String,
    ) -> Result<Option<String>, WitError> {
        let call = with_state(accessor, |state| state.call());
        classify(call.api().cache_get(call.plugin(), &key).await)
    }

    async fn set(
        accessor: &wasmtime::component::Accessor<T, Self>,
        key: String,
        value: String,
        ttl_seconds: Option<u32>,
    ) -> Result<(), WitError> {
        let call = with_state(accessor, |state| state.call());
        classify(
            call.api()
                .cache_set(call.plugin(), &key, &value, ttl_seconds)
                .await,
        )
    }

    async fn delete(
        accessor: &wasmtime::component::Accessor<T, Self>,
        key: String,
    ) -> Result<bool, WitError> {
        let call = with_state(accessor, |state| state.call());
        classify(call.api().cache_delete(call.plugin(), &key).await)
    }

    async fn clear(accessor: &wasmtime::component::Accessor<T, Self>) -> Result<(), WitError> {
        let call = with_state(accessor, |state| state.call());
        classify(call.api().cache_clear(call.plugin()).await)
    }
}
