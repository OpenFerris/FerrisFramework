//! `process` import bridge: programs the host runs on the app's behalf.
//!
//! `process` is specific: running a program executes host code, so declaring it
//! is the request and the grant. The child belongs to the host (the running
//! server's supervisor), never to the guest: the bridge only forwards, and a
//! runtime without a supervisor answers the typed `unsupported` failure.

use crate::ferris::framework::process as wit_process;
use crate::ferris::framework::types::Error as WitError;
use crate::host::{Capability, HostState, ProcessSpec};

use super::{classify, with_state};

impl crate::ferris::framework::process::Host for HostState {}

impl<T> crate::ferris::framework::process::HostWithStore<T>
    for wasmtime::component::HasSelf<HostState>
where
    T: 'static,
{
    async fn run(
        accessor: &wasmtime::component::Accessor<T, Self>,
        spec: wit_process::ProcessSpec,
    ) -> Result<wit_process::ProcessOutput, WitError> {
        let call = with_state(accessor, |state| {
            state.require(Capability::Process)?;
            Ok(state.call())
        })?;
        let spec = ProcessSpec::from(spec);
        classify(call.api().process_run(call.plugin(), &spec).await).map(Into::into)
    }

    async fn spawn(
        accessor: &wasmtime::component::Accessor<T, Self>,
        spec: wit_process::ProcessSpec,
    ) -> Result<String, WitError> {
        let call = with_state(accessor, |state| {
            state.require(Capability::Process)?;
            Ok(state.call())
        })?;
        let spec = ProcessSpec::from(spec);
        classify(call.api().process_spawn(call.plugin(), &spec).await)
    }

    async fn wait(
        accessor: &wasmtime::component::Accessor<T, Self>,
        process_id: String,
    ) -> Result<wit_process::ProcessOutput, WitError> {
        let call = with_state(accessor, |state| {
            state.require(Capability::Process)?;
            Ok(state.call())
        })?;
        classify(call.api().process_wait(call.plugin(), &process_id).await).map(Into::into)
    }

    async fn kill(
        accessor: &wasmtime::component::Accessor<T, Self>,
        process_id: String,
    ) -> Result<(), WitError> {
        let call = with_state(accessor, |state| {
            state.require(Capability::Process)?;
            Ok(state.call())
        })?;
        classify(call.api().process_kill(call.plugin(), &process_id).await)
    }
}
