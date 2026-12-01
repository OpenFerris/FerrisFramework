//! `pki` import bridge: the host CA signs, reports and revokes the app's
//! certificates. The CA private key never crosses into the guest.

use crate::ferris::framework::pki as wit_pki;
use crate::ferris::framework::types::Error as WitError;
use crate::host::conversions::cert_usage_from_wit;
use crate::host::{Capability, CertUsage, HostState};

use super::{classify, with_state};

impl crate::ferris::framework::pki::Host for HostState {}

impl<T> crate::ferris::framework::pki::HostWithStore<T> for wasmtime::component::HasSelf<HostState>
where
    T: 'static,
{
    async fn sign(
        accessor: &wasmtime::component::Accessor<T, Self>,
        csr_der_b64: String,
        ttl_seconds: u32,
        usage: wit_pki::CertUsage,
    ) -> Result<String, WitError> {
        let usage = cert_usage_from_wit(usage);
        let call = with_state(accessor, |state| {
            state.require(Capability::Pki)?;
            if usage == CertUsage::Server {
                // A server certificate is only useful if the app may actually serve
                // TLS with it, so the two grants travel together.
                state.require(Capability::TlsServer)?;
            }
            Ok(state.call())
        })?;
        classify(
            call.api()
                .pki_sign_csr_usage(call.plugin(), &csr_der_b64, ttl_seconds, usage)
                .await,
        )
    }

    async fn ca(accessor: &wasmtime::component::Accessor<T, Self>) -> Result<String, WitError> {
        let call = with_state(accessor, |state| {
            state.require(Capability::Pki)?;
            Ok(state.call())
        })?;
        classify(call.api().pki_ca_cert().await)
    }

    async fn revoke(
        accessor: &wasmtime::component::Accessor<T, Self>,
        fingerprint: String,
    ) -> Result<(), WitError> {
        let call = with_state(accessor, |state| {
            state.require(Capability::Pki)?;
            Ok(state.call())
        })?;
        classify(call.api().pki_revoke(call.plugin(), &fingerprint).await)
    }

    async fn is_revoked(
        accessor: &wasmtime::component::Accessor<T, Self>,
        fingerprint: String,
    ) -> Result<bool, WitError> {
        let call = with_state(accessor, |state| {
            state.require(Capability::Pki)?;
            Ok(state.call())
        })?;
        classify(call.api().pki_is_revoked(&fingerprint).await)
    }
}
