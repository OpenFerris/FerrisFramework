//! `http` import bridge: the policy-checked outbound call.
//!
//! The host owns the socket, the TLS handshake and every cap. What is real here
//! is the capability gate, the host allow-list check and resolving `tls-material`
//! into the PEM the transport consumes.

use crate::ferris::framework::http as wit_http;
use crate::ferris::framework::types as wit_types;
use crate::host::{Capability, HostState, OutboundHttpRequest, OutboundTls, TlsProtocol};

use super::{classify, with_state};

/// Read a PEM file named by `tls-material.secret` from the app's world.
///
/// The path is relative to the world root and confined to it (`world_path`
/// refuses `..`, absolute paths and anything that resolves outside). The bytes
/// are never logged and never included in an error message: the error names the
/// path, not the material.
fn read_world_secret(world: &std::path::Path, path: &str) -> Result<String, wit_types::Error> {
    let relative = std::path::Path::new(path.trim());
    let file = ferris_core::plugins::world_path(world, relative).map_err(|e| {
        wit_types::Error::PermissionDenied(format!("tls-material.secret `{path}`: {e}"))
    })?;
    std::fs::read_to_string(&file)
        .map_err(|e| wit_types::Error::NotFound(format!("tls-material.secret `{path}`: {e}")))
}

impl crate::ferris::framework::http::Host for HostState {}

impl<T> crate::ferris::framework::http::HostWithStore<T> for wasmtime::component::HasSelf<HostState>
where
    T: 'static,
{
    async fn send(
        accessor: &wasmtime::component::Accessor<T, Self>,
        mut request: wit_http::Request,
    ) -> Result<wit_http::Response, wit_types::Error> {
        let (call, outbound) = with_state(accessor, move |state| {
            // Outbound egress is a capability, not a default. `http` keeps the host
            // allow-list; `http-unrestricted` ignores it and only an app granted it
            // may widen the declaration, so a call asking to widen it is refused.
            state.require(Capability::Http)?;
            let unrestricted = state.grant_set().contains(Capability::HttpUnrestricted);
            // The manifest declaration is the request; the operator approval is
            // the grant. Check it here so an app that declares
            // `http-unrestricted` without an approving `grants.toml` cannot skip
            // the host allow-list or disable TLS verification.
            if unrestricted {
                state.require(Capability::HttpUnrestricted)?;
            }
            if request.policy.as_ref().is_some_and(|p| p.allow_credentials) {
                // Forwarding `Authorization`/`Cookie` needs `http-unrestricted`,
                // exactly as `http-policy.allow-credentials` documents. The header
                // hygiene in the host service is what actually drops them.
                state.require(Capability::HttpUnrestricted)?;
            }
            if request.tls.is_some() {
                state.require(Capability::TlsClient)?;
            }
            // The TLS record is the one field the bridge resolves itself: take it
            // out of the request (no clone) before the record is consumed.
            let tls = request.tls.take();
            // By value: method, URL, headers and body are moved into the host
            // record, so a large upload body is not copied here.
            let mut outbound = OutboundHttpRequest::from_wit(request);
            outbound.unrestricted = unrestricted;
            // The manifest's `allowed-hosts` list is the request; the operator's
            // `grants.toml` is the grant. A sandboxed call needs both to name the
            // host. `http-unrestricted` keeps its documented meaning of skipping
            // the host allow-list, and is already operator-gated above.
            if !unrestricted
                && let Some(host) = reqwest::Url::parse(outbound.url.trim())
                    .ok()
                    .and_then(|url| url.host_str().map(str::to_string))
            {
                state.require_http_host(&host, &outbound.allowed_hosts)?;
            }
            // Resolve the TLS material *here*: reading a `secret` key is a
            // capability check on the app's config store, and the transport that
            // builds the config has no database identity of its own.
            outbound.tls = state.resolve_outbound_tls(tls)?;
            Ok((state.call(), outbound))
        })?;
        classify(call.api().http_request(&outbound).await).map(Into::into)
    }
}

impl HostState {
    /// Resolve a declared `tls-client` policy into the host record the client
    /// builder consumes: every `tls-material.secret` becomes its stored PEM,
    /// which is what makes a rotating key a config change instead of a new
    /// `describe()`.
    ///
    /// # Errors
    ///
    /// `permission-denied` when the material lives behind `secrets` and the app
    /// does not hold it, `not-found` when the key was never provisioned, and
    /// `permission-denied` for `verify: false` without the specific
    /// `http-unrestricted` privilege (disabling verification is a deliberate
    /// widening, so it is declared and auditable).
    fn resolve_outbound_tls(
        &self,
        declared: Option<wit_types::TlsClient>,
    ) -> Result<Option<OutboundTls>, wit_types::Error> {
        let Some(declared) = declared else {
            return Ok(None);
        };
        if !declared.verify {
            // Disabling verification is a deliberate widening: the manifest
            // must declare it *and* the operator must approve it.
            self.require(Capability::HttpUnrestricted)?;
        }
        let cert = declared
            .cert
            .map(|material| self.resolve_tls_material(material))
            .transpose()?;
        let key = declared
            .key
            .map(|material| self.resolve_tls_material(material))
            .transpose()?;
        let ca = declared
            .ca
            .map(|material| self.resolve_tls_material(material))
            .transpose()?;
        Ok(Some(OutboundTls {
            cert,
            key,
            ca,
            server_name: declared.server_name,
            alpn: declared.alpn,
            min_version: match declared.min_version {
                wit_types::TlsVersion::Tls12 => TlsProtocol::Tls12,
                wit_types::TlsVersion::Tls13 => TlsProtocol::Tls13,
            },
            verify: declared.verify,
        }))
    }

    /// One piece of TLS material as PEM: inline, or a file inside the app's
    /// world (`tls-material.secret` is a path such as `secrets/client.pem`).
    ///
    /// The app owns that directory, so the material rotates without a new
    /// `describe()` and never travels through a config row the host would have
    /// to make readable. The path is confined exactly like every other world
    /// access. The material is taken by value: an inline PEM is moved out of
    /// the variant, not cloned.
    fn resolve_tls_material(
        &self,
        material: wit_types::TlsMaterial,
    ) -> Result<String, wit_types::Error> {
        match material {
            wit_types::TlsMaterial::Pem(pem) => Ok(pem),
            wit_types::TlsMaterial::Secret(path) => {
                let Some(world) = self.world() else {
                    return Err(wit_types::Error::PermissionDenied(
                        "tls-material.secret needs the `filesystem` capability".to_string(),
                    ));
                };
                read_world_secret(world, &path)
            }
        }
    }
}
