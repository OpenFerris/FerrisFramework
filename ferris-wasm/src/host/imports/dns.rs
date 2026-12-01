//! `dns` import bridge: one authoritative zone the host binds and answers.
//!
//! The guest supplies records; the host encodes them and answers queries. The
//! bridge only checks `dns-server` and forwards.

use crate::ferris::framework::dns as wit_dns;
use crate::ferris::framework::types as wit_types;
use crate::host::{Capability, DnsZone, HostState};

use super::{classify, with_state};

impl crate::ferris::framework::dns::Host for HostState {}

impl<T> crate::ferris::framework::dns::HostWithStore<T> for wasmtime::component::HasSelf<HostState>
where
    T: 'static,
{
    async fn serve(
        accessor: &wasmtime::component::Accessor<T, Self>,
        zone: wit_dns::Zone,
    ) -> Result<String, wit_types::Error> {
        let call = with_state(accessor, |state| {
            state.require(Capability::DnsServer)?;
            Ok(state.call())
        })?;
        let zone = DnsZone::from(zone);
        classify(call.api().dns_serve(call.plugin(), &zone).await)
    }

    async fn update(
        accessor: &wasmtime::component::Accessor<T, Self>,
        listener_id: String,
        zone: wit_dns::Zone,
    ) -> Result<(), wit_types::Error> {
        let call = with_state(accessor, |state| {
            state.require(Capability::DnsServer)?;
            Ok(state.call())
        })?;
        let zone = DnsZone::from(zone);
        classify(
            call.api()
                .dns_update(call.plugin(), &listener_id, &zone)
                .await,
        )
    }

    async fn stop(accessor: &wasmtime::component::Accessor<T, Self>, listener_id: String) {
        // Idempotent and infallible at the wire; a refused stop is logged, not
        // silently swallowed. The capability is still checked before the
        // transport ever sees the id.
        let Some(call) = with_state(accessor, |state| {
            state
                .require(Capability::DnsServer)
                .ok()
                .map(|()| state.call())
        }) else {
            return;
        };
        let result = classify(call.api().dns_stop(call.plugin(), &listener_id).await);
        if let Err(error) = result {
            tracing::warn!(%error, %listener_id, "dns.stop failed");
        }
    }
}
