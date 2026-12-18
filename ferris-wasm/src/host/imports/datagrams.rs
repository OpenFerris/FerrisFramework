//! `datagrams` import bridge: connected UDP sockets, UDP listeners and
//! raw/ICMP sockets.
//!
//! `udp`, `raw-sockets` and `dns-server` are specific capabilities: the host
//! opens the descriptor, so declaring one is both the request and the grant.
//! Nothing here binds a socket — the bridge forwards to
//! [`HostApi`](crate::host::HostApi), whose default answers the typed
//! `unsupported` failure until the server registers a datagram transport.

use crate::ferris::framework::datagrams as wit_datagrams;
use crate::ferris::framework::types as wit_types;
use crate::host::conversions::raw_spec_from_wit;
use crate::host::{Capability, HostState, UdpListenerSpec, UdpSpec};

use super::{classify, with_state};

impl crate::ferris::framework::datagrams::Host for HostState {}

impl<T> crate::ferris::framework::datagrams::HostWithStore<T>
    for wasmtime::component::HasSelf<HostState>
where
    T: 'static,
{
    async fn udp_connect(
        accessor: &wasmtime::component::Accessor<T, Self>,
        spec: wit_datagrams::UdpSpec,
    ) -> Result<String, wit_types::Error> {
        let call = with_state(accessor, |state| {
            state.require(Capability::Udp)?;
            Ok(state.call())
        })?;
        let spec = UdpSpec::from(spec);
        classify(call.api().udp_connect(call.plugin(), &spec).await)
    }

    async fn udp_listen(
        accessor: &wasmtime::component::Accessor<T, Self>,
        spec: wit_datagrams::UdpListener,
    ) -> Result<String, wit_types::Error> {
        let call = with_state(accessor, |state| {
            state.require(Capability::Udp)?;
            Ok(state.call())
        })?;
        let spec = UdpListenerSpec::from(spec);
        classify(call.api().udp_listen(call.plugin(), &spec).await)
    }

    async fn udp_send(
        accessor: &wasmtime::component::Accessor<T, Self>,
        stream_id: String,
        datagram: Vec<u8>,
        peer: Option<String>,
    ) -> Result<(), wit_types::Error> {
        let call = with_state(accessor, |state| {
            state.require(Capability::Udp)?;
            Ok(state.call())
        })?;
        classify(
            call.api()
                .udp_send(call.plugin(), &stream_id, &datagram, peer.as_deref())
                .await,
        )
    }

    async fn udp_close(accessor: &wasmtime::component::Accessor<T, Self>, stream_id: String) {
        // Idempotent by contract and infallible at the boundary (`udp-close`
        // has no `result`), but an ungranted capability is still not something
        // to ignore: the guest gets the typed failure through the next call it
        // makes. Closing a socket the app does not own must not succeed
        // silently, so the transport checks `app` scoping; here the capability
        // gate is the only decision the bridge can make.
        let Some(call) = with_state(accessor, |state| {
            state.require(Capability::Udp).ok().map(|()| state.call())
        }) else {
            return;
        };
        let result = classify(call.api().udp_close(call.plugin(), &stream_id).await);
        if let Err(error) = result {
            tracing::warn!(%error, %stream_id, "datagrams.udp-close failed");
        }
    }

    async fn raw_open(
        accessor: &wasmtime::component::Accessor<T, Self>,
        spec: wit_datagrams::RawSpec,
    ) -> Result<String, wit_types::Error> {
        let call = with_state(accessor, |state| {
            state.require(Capability::RawSockets)?;
            Ok(state.call())
        })?;
        let spec = raw_spec_from_wit(spec)?;
        classify(call.api().raw_open(call.plugin(), &spec).await)
    }

    async fn raw_send(
        accessor: &wasmtime::component::Accessor<T, Self>,
        stream_id: String,
        packet: Vec<u8>,
        destination: Option<String>,
    ) -> Result<(), wit_types::Error> {
        let call = with_state(accessor, |state| {
            state.require(Capability::RawSockets)?;
            Ok(state.call())
        })?;
        classify(
            call.api()
                .raw_send(call.plugin(), &stream_id, &packet, destination.as_deref())
                .await,
        )
    }

    async fn raw_close(accessor: &wasmtime::component::Accessor<T, Self>, stream_id: String) {
        // See `udp_close`: the wire call has no `result`, so the bridge logs
        // what the transport refused instead of claiming success.
        let Some(call) = with_state(accessor, |state| {
            state
                .require(Capability::RawSockets)
                .ok()
                .map(|()| state.call())
        }) else {
            return;
        };
        let result = classify(call.api().raw_close(call.plugin(), &stream_id).await);
        if let Err(error) = result {
            tracing::warn!(%error, %stream_id, "datagrams.raw-close failed");
        }
    }
}
