//! `pki` import bridge: the host CA signs, reports and revokes the app's
//! certificates. The CA private key never crosses into the guest.

use crate::ferris::framework::pki as wit_pki;
use crate::ferris::framework::types::Error as WitError;
use crate::host::conversions::cert_usage_from_wit;
use crate::host::{Capability, CertUsage, HostState};

use super::block_on;

impl crate::ferris::framework::pki::Host for HostState {
    fn sign(
        &mut self,
        csr_der_b64: String,
        ttl_seconds: u32,
        usage: wit_pki::CertUsage,
    ) -> Result<String, WitError> {
        self.require(Capability::Pki)?;
        let usage = cert_usage_from_wit(usage);
        if usage == CertUsage::Server {
            // A server certificate is only useful if the app may actually serve
            // TLS with it, so the two grants travel together.
            self.require(Capability::TlsServer)?;
        }
        let plugin = self.plugin_name.clone();
        block_on(async {
            self.api()
                .pki_sign_csr_usage(&plugin, &csr_der_b64, ttl_seconds, usage)
                .await
        })
    }

    fn ca(&mut self) -> Result<String, WitError> {
        self.require(Capability::Pki)?;
        block_on(async { self.api().pki_ca_cert().await })
    }

    fn revoke(&mut self, fingerprint: String) -> Result<(), WitError> {
        self.require(Capability::Pki)?;
        let plugin = self.plugin_name.clone();
        block_on(async { self.api().pki_revoke(&plugin, &fingerprint).await })
    }

    fn is_revoked(&mut self, fingerprint: String) -> Result<bool, WitError> {
        self.require(Capability::Pki)?;
        block_on(async { self.api().pki_is_revoked(&fingerprint).await })
    }
}
