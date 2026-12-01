//! `dns` import bridge: one authoritative zone the host binds and answers.
//!
//! The guest supplies records; the host encodes them and answers queries. The
//! bridge only checks `dns-server` and forwards.

use crate::ferris::framework::dns as wit_dns;
use crate::ferris::framework::types as wit_types;
use crate::host::{Capability, DnsZone, HostState};

use super::block_on;

impl crate::ferris::framework::dns::Host for HostState {
    fn serve(&mut self, zone: wit_dns::Zone) -> Result<String, wit_types::Error> {
        self.require(Capability::DnsServer)?;
        let zone = DnsZone::from(zone);
        let plugin = self.plugin_name.clone();
        block_on(async { self.api().dns_serve(&plugin, &zone).await })
    }

    fn update(&mut self, listener_id: String, zone: wit_dns::Zone) -> Result<(), wit_types::Error> {
        self.require(Capability::DnsServer)?;
        let zone = DnsZone::from(zone);
        let plugin = self.plugin_name.clone();
        block_on(async { self.api().dns_update(&plugin, &listener_id, &zone).await })
    }

    fn stop(&mut self, listener_id: String) {
        // Idempotent and infallible at the wire; a refused stop is logged, not
        // silently swallowed.
        if self.require(Capability::DnsServer).is_err() {
            return;
        }
        let plugin = self.plugin_name.clone();
        let result = block_on(async { self.api().dns_stop(&plugin, &listener_id).await });
        if let Err(error) = result {
            tracing::warn!(%error, %listener_id, "dns.stop failed");
        }
    }
}
