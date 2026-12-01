//! `streams` import bridge: byte streams the app opens or owns.
//!
//! The host owns every socket. The bridge checks the capability, forwards to
//! [`HostApi`](crate::host::HostApi) and lets the server's transport do the
//! actual connect/bind/read/write. A transport that is not wired yet answers
//! the typed `unimplemented` failure, never a fabricated `Ok`.

use crate::ferris::framework::streams as wit_streams;
use crate::ferris::framework::types as wit_types;
use crate::host::conversions::connect_spec_from_wit;
use crate::host::{Capability, HostState, ListenerTransport, StreamInfo, StreamListenerSpec};

use super::block_on;

impl crate::ferris::framework::streams::Host for HostState {
    fn connect(&mut self, spec: wit_streams::ConnectSpec) -> Result<String, wit_types::Error> {
        self.require(Capability::Streams)?;
        if ListenerTransport::from(spec.transport).is_datagram() {
            // The contract is explicit: byte streams only, datagrams go through
            // `datagrams.udp-connect`/`raw-open`. Refusing beats opening a
            // stream socket for a request that named UDP.
            return Err(wit_types::Error::ValidationFailed(
                "streams.connect carries byte streams only; use datagrams.udp-connect".to_string(),
            ));
        }
        if spec.tls.is_some() {
            // A TLS stream is an outbound handshake with the app's material.
            self.require(Capability::TlsClient)?;
        }
        let outbound = connect_spec_from_wit(spec);
        let plugin = self.plugin_name.clone();
        block_on(async { self.api().streams_connect(&plugin, &outbound).await })
    }

    fn listen(&mut self, spec: wit_types::StreamListen) -> Result<String, wit_types::Error> {
        // A listener is a specific capability by definition (`streams-listen`),
        // and a TLS listener additionally needs the app's `tls-server` material.
        self.require(Capability::StreamsListen)?;
        if ListenerTransport::from(spec.transport).is_datagram() {
            return Err(wit_types::Error::ValidationFailed(
                "streams.listen carries byte streams only; use datagrams.udp-listen or raw-open"
                    .to_string(),
            ));
        }
        if spec.tls.is_some() {
            self.require(Capability::TlsServer)?;
        }
        let spec = StreamListenerSpec::from(spec);
        let plugin = self.plugin_name.clone();
        block_on(async { self.api().streams_listen(&plugin, &spec).await })
    }

    fn send(&mut self, stream_id: String, bytes: Vec<u8>) -> Result<(), wit_types::Error> {
        self.require(Capability::Streams)?;
        let plugin = self.plugin_name.clone();
        block_on(async { self.api().streams_send(&plugin, &stream_id, &bytes).await })
    }

    fn close(&mut self, stream_id: String) -> Result<(), wit_types::Error> {
        self.require(Capability::Streams)?;
        let plugin = self.plugin_name.clone();
        block_on(async { self.api().streams_close(&plugin, &stream_id).await })
    }

    fn describe(&mut self, stream_id: String) -> Result<wit_streams::StreamInfo, wit_types::Error> {
        self.require(Capability::Streams)?;
        block_on(async {
            self.api()
                .streams_info(&stream_id)
                .await
                .map(StreamInfo::into_wit)
        })
    }

    fn read_state(&mut self, stream_id: String) -> Result<Vec<u8>, wit_types::Error> {
        self.require(Capability::Streams)?;
        block_on(async { self.api().streams_state(&stream_id).await })
    }

    fn write_state(&mut self, stream_id: String, pending: Vec<u8>) -> Result<(), wit_types::Error> {
        self.require(Capability::Streams)?;
        block_on(async { self.api().streams_set_state(&stream_id, &pending).await })
    }
}
