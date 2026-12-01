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

use super::classify;

impl crate::ferris::framework::datagrams::Host for HostState {
    async fn udp_connect(
        &mut self,
        spec: wit_datagrams::UdpSpec,
    ) -> Result<String, wit_types::Error> {
        self.require(Capability::Udp)?;
        let spec = UdpSpec::from(spec);
        let plugin = self.plugin_name.clone();
        classify(self.api().udp_connect(&plugin, &spec).await)
    }

    async fn udp_listen(
        &mut self,
        spec: wit_datagrams::UdpListener,
    ) -> Result<String, wit_types::Error> {
        self.require(Capability::Udp)?;
        let spec = UdpListenerSpec::from(spec);
        let plugin = self.plugin_name.clone();
        classify(self.api().udp_listen(&plugin, &spec).await)
    }

    async fn udp_send(
        &mut self,
        stream_id: String,
        datagram: Vec<u8>,
        peer: Option<String>,
    ) -> Result<(), wit_types::Error> {
        self.require(Capability::Udp)?;
        let plugin = self.plugin_name.clone();
        classify(
            self.api()
                .udp_send(&plugin, &stream_id, &datagram, peer.as_deref())
                .await,
        )
    }

    async fn udp_close(&mut self, stream_id: String) {
        // Idempotent by contract and infallible at the boundary (`udp-close`
        // has no `result`), but an ungranted capability is still not something
        // to ignore: the guest gets the typed failure through the next call it
        // makes. Closing a socket the app does not own must not succeed
        // silently, so the transport checks `app` scoping; here the capability
        // gate is the only decision the bridge can make.
        if self.require(Capability::Udp).is_err() {
            return;
        }
        let plugin = self.plugin_name.clone();
        let result = classify(self.api().udp_close(&plugin, &stream_id).await);
        if let Err(error) = result {
            tracing::warn!(%error, %stream_id, "datagrams.udp-close failed");
        }
    }

    async fn raw_open(&mut self, spec: wit_datagrams::RawSpec) -> Result<String, wit_types::Error> {
        self.require(Capability::RawSockets)?;
        let spec = raw_spec_from_wit(spec)?;
        let plugin = self.plugin_name.clone();
        classify(self.api().raw_open(&plugin, &spec).await)
    }

    async fn raw_send(
        &mut self,
        stream_id: String,
        packet: Vec<u8>,
        destination: Option<String>,
    ) -> Result<(), wit_types::Error> {
        self.require(Capability::RawSockets)?;
        let plugin = self.plugin_name.clone();
        classify(
            self.api()
                .raw_send(&plugin, &stream_id, &packet, destination.as_deref())
                .await,
        )
    }

    async fn raw_close(&mut self, stream_id: String) {
        // See `udp_close`: the wire call has no `result`, so the bridge logs
        // what the transport refused instead of claiming success.
        if self.require(Capability::RawSockets).is_err() {
            return;
        }
        let plugin = self.plugin_name.clone();
        let result = classify(self.api().raw_close(&plugin, &stream_id).await);
        if let Err(error) = result {
            tracing::warn!(%error, %stream_id, "datagrams.raw-close failed");
        }
    }
}
