//! Host-side runtime definitions loaded from an app world's fixture rows.
//!
//! Routes and API methods used to be WIT `declaration` variants. They are
//! durable metadata now: an app writes `Route` and `Method` rows in
//! `fixtures/*.json`, the fixture pipeline applies them to the matching
//! `DocTypes`, and the host projects the same records into the router and method
//! registry. This module is that projection, kept independent from the guest's
//! `describe()`.

use anyhow::{Context, Result, bail};
use ferris_api::app_metadata::{FixtureRecord, MetadataBundle};
use serde_json::Value as Json;

use crate::descriptor::{MethodSpec, RouteKind, RouteSpec};
use crate::ferris::framework::types::{
    ClientAuth, RouteAuth, StreamListen, StreamTransport, TlsMaterial, TlsServer, TlsVersion,
};

/// The fixture `DocType` naming one app route.
pub const ROUTE_DOCTYPE: &str = "Route";
/// The fixture `DocType` naming one API method.
pub const METHOD_DOCTYPE: &str = "Method";

/// Routes and methods loaded from one app world's `fixtures/*.json`.
#[derive(Debug, Clone, Default)]
pub struct HostDefinitions {
    pub routes: Vec<RouteSpec>,
    pub methods: Vec<MethodSpec>,
}

impl HostDefinitions {
    /// Whether these definitions need a worker to answer requests or methods.
    #[must_use]
    pub const fn needs_process(&self) -> bool {
        !self.routes.is_empty() || !self.methods.is_empty()
    }

    /// Validate the fixture definitions against the app's declared
    /// capabilities and the host's reserved route ids, mirroring the checks the
    /// descriptor used to enforce.
    ///
    /// # Errors
    ///
    /// An `overrides` method without the `overrides` capability, or a route id
    /// reserved by the host.
    pub fn validate_against(
        &self,
        described: &crate::ferris::framework::descriptor::Descriptor,
    ) -> Result<()> {
        let overrides = described.capabilities.iter().any(|capability| {
            matches!(
                capability,
                crate::ferris::framework::types::Capability::Overrides
            )
        });
        if !overrides && self.methods.iter().any(|method| method.overrides) {
            bail!("app declares an `overrides` method without the `overrides` capability");
        }
        for (reserved, purpose) in [
            ("virtual-call", "Virtual DocTypes"),
            ("virtual-field", "Virtual DocFields"),
            ("virtual-fields", "Virtual DocField batches"),
            ("app-install", "the install lifecycle hook"),
            ("app-migrate", "the migrate lifecycle hook"),
            ("app-uninstall", "the uninstall lifecycle hook"),
        ] {
            if self.routes.iter().any(|route| route.id == reserved) {
                bail!("route id `{reserved}` is reserved by the host for {purpose}");
            }
        }
        Ok(())
    }

    /// Project the `Route` and `Method` fixture rows of `bundle`.
    ///
    /// # Errors
    ///
    /// A malformed definition names its file and row. Non-definition fixtures
    /// are ignored here; the engine applies them as ordinary rows.
    pub fn from_bundle(bundle: &MetadataBundle) -> Result<Self> {
        let mut definitions = Self::default();
        for fixture in &bundle.fixtures {
            match fixture.doctype.trim() {
                ROUTE_DOCTYPE => {
                    definitions
                        .routes
                        .push(route_from_fixture(fixture).with_context(|| {
                            format!(
                                "invalid Route fixture `{}` in {}",
                                fixture.name,
                                fixture.path.display()
                            )
                        })?);
                }
                METHOD_DOCTYPE => {
                    definitions
                        .methods
                        .push(method_from_fixture(fixture).with_context(|| {
                            format!(
                                "invalid Method fixture `{}` in {}",
                                fixture.name,
                                fixture.path.display()
                            )
                        })?);
                }
                _ => {}
            }
        }
        Ok(definitions)
    }
}

fn object(fixture: &FixtureRecord) -> Result<serde_json::Map<String, Json>> {
    let json = fixture.value.to_json();
    json.as_object()
        .cloned()
        .ok_or_else(|| anyhow::anyhow!("the fixture row must be a JSON object"))
}

fn string(map: &serde_json::Map<String, Json>, keys: &[&str]) -> Option<String> {
    for key in keys {
        if let Some(text) = map.get(*key).and_then(Json::as_str) {
            let trimmed = text.trim();
            if !trimmed.is_empty() {
                return Some(trimmed.to_string());
            }
        }
    }
    None
}

fn integer<T: serde::de::DeserializeOwned>(
    map: &serde_json::Map<String, Json>,
    keys: &[&str],
) -> Result<Option<T>> {
    for key in keys {
        if let Some(value) = map.get(*key) {
            if value.is_null() {
                continue;
            }
            let parsed = serde_json::from_value::<T>(value.clone())
                .with_context(|| format!("`{key}` has the wrong type"))?;
            return Ok(Some(parsed));
        }
    }
    Ok(None)
}

fn boolean(map: &serde_json::Map<String, Json>, keys: &[&str]) -> bool {
    for key in keys {
        if let Some(value) = map.get(*key) {
            match value {
                Json::Bool(flag) => return *flag,
                Json::Number(number) => return number.as_i64().is_some_and(|n| n != 0),
                Json::String(text) => {
                    return matches!(text.trim(), "1" | "true" | "True" | "yes" | "Yes");
                }
                _ => {}
            }
        }
    }
    false
}

fn route_from_fixture(fixture: &FixtureRecord) -> Result<RouteSpec> {
    let map = object(fixture)?;
    let id = string(&map, &["name", "id"]).unwrap_or_else(|| fixture.name.clone());
    if id.trim().is_empty() {
        bail!("a route needs a non-empty id");
    }
    let path = string(&map, &["path"]).ok_or_else(|| anyhow::anyhow!("`path` is required"))?;
    let method = string(&map, &["method"]).unwrap_or_else(|| "*".to_string());
    let kind = match string(&map, &["kind"]).as_deref() {
        None | Some("http") => RouteKind::Http,
        Some("%stream" | "stream") => RouteKind::Stream,
        Some(other) => bail!("`kind` must be `http` or `stream`, not `{other}`"),
    };
    let auth = map
        .get("auth")
        .filter(|value| !value.is_null())
        .map(parse_auth)
        .transpose()?;
    let body_limit = integer::<u32>(&map, &["body_limit", "body-limit"])?;
    let tls_server = map
        .get("tls_server")
        .or_else(|| map.get("tls-server"))
        .filter(|value| !value.is_null())
        .map(parse_tls_server)
        .transpose()?;
    let listener = map
        .get("listener")
        .filter(|value| !value.is_null())
        .map(parse_listener)
        .transpose()?
        .map(crate::host::StreamListenerSpec::from);
    Ok(RouteSpec {
        id,
        method,
        path,
        kind,
        auth,
        body_limit,
        tls_server,
        listener,
    })
}

fn method_from_fixture(fixture: &FixtureRecord) -> Result<MethodSpec> {
    let map = object(fixture)?;
    let name = string(&map, &["name"]).unwrap_or_else(|| fixture.name.clone());
    if name.trim().is_empty() {
        bail!("a method needs a non-empty name");
    }
    let params = match map.get("params") {
        None | Some(Json::Null) => Vec::new(),
        Some(value) => serde_json::from_value::<Vec<(String, String)>>(value.clone())
            .context("`params` must be an array of [name, type] pairs")?,
    };
    Ok(MethodSpec {
        name,
        params,
        returns: string(&map, &["returns"]).unwrap_or_else(|| "json".to_string()),
        description: string(&map, &["description"]).unwrap_or_default(),
        overrides: boolean(&map, &["overrides"]),
    })
}

fn parse_auth(value: &Json) -> Result<RouteAuth> {
    match value {
        Json::String(text) => match text.trim() {
            "none" => Ok(RouteAuth::None),
            "session" => Ok(RouteAuth::Session),
            other => match other.strip_prefix("capability:") {
                Some(name) if !name.trim().is_empty() => {
                    Ok(RouteAuth::Capability(name.trim().to_string()))
                }
                _ => bail!(
                    "`auth` must be `none`, `session`, `capability:<name>` or a variant object"
                ),
            },
        },
        Json::Object(map) => {
            if map.contains_key("none") {
                return Ok(RouteAuth::None);
            }
            if map.contains_key("session") {
                return Ok(RouteAuth::Session);
            }
            if let Some(Json::String(name)) = map.get("capability")
                && !name.trim().is_empty()
            {
                return Ok(RouteAuth::Capability(name.trim().to_string()));
            }
            bail!("`auth` object must be `{{none}}`, `{{session}}` or `{{capability: name}}`")
        }
        _ => bail!("`auth` must be a string or a variant object"),
    }
}

fn parse_material(value: &Json) -> Result<TlsMaterial> {
    match value {
        Json::String(text) => text.strip_prefix("pem:").map_or_else(
            || match text.strip_prefix("secret:") {
                Some(path) => Ok(TlsMaterial::Secret(path.to_string())),
                None if text.contains("BEGIN ") => Ok(TlsMaterial::Pem(text.clone())),
                None => Ok(TlsMaterial::Secret(text.clone())),
            },
            |pem| Ok(TlsMaterial::Pem(pem.to_string())),
        ),
        Json::Object(map) => {
            if let Some(Json::String(pem)) = map.get("pem") {
                return Ok(TlsMaterial::Pem(pem.clone()));
            }
            if let Some(Json::String(secret)) = map.get("secret") {
                return Ok(TlsMaterial::Secret(secret.clone()));
            }
            bail!("TLS material must be `{{pem: ...}}` or `{{secret: ...}}`")
        }
        _ => bail!("TLS material must be a string or an object"),
    }
}

fn parse_tls_server(value: &Json) -> Result<TlsServer> {
    let map = value
        .as_object()
        .ok_or_else(|| anyhow::anyhow!("`tls_server` must be an object"))?;
    let cert = map
        .get("cert")
        .ok_or_else(|| anyhow::anyhow!("`tls_server.cert` is required"))
        .and_then(parse_material)?;
    let key = map
        .get("key")
        .ok_or_else(|| anyhow::anyhow!("`tls_server.key` is required"))
        .and_then(parse_material)?;
    let ca = map
        .get("ca")
        .filter(|value| !value.is_null())
        .map(parse_material)
        .transpose()?;
    let client_auth = match string(map, &["client_auth", "client-auth"]).as_deref() {
        None | Some("none") => ClientAuth::None,
        Some("optional") => ClientAuth::Optional,
        Some("required") => ClientAuth::Required,
        Some(other) => bail!("unknown `client_auth` `{other}`"),
    };
    let sni = string_list(map.get("sni"))?;
    let alpn = string_list(map.get("alpn"))?;
    let min_version = match string(map, &["min_version", "min-version"]).as_deref() {
        None | Some("tls12") => TlsVersion::Tls12,
        Some("tls13") => TlsVersion::Tls13,
        Some(other) => bail!("unknown TLS `min_version` `{other}`"),
    };
    Ok(TlsServer {
        cert,
        key,
        ca,
        client_auth,
        sni,
        alpn,
        min_version,
    })
}

fn parse_listener(value: &Json) -> Result<StreamListen> {
    let map = value
        .as_object()
        .ok_or_else(|| anyhow::anyhow!("`listener` must be an object"))?;
    let transport = match string(map, &["transport"]).as_deref() {
        Some("websocket") => StreamTransport::Websocket,
        Some("tcp") => StreamTransport::Tcp,
        Some("tls") => StreamTransport::Tls,
        Some("udp") => StreamTransport::Udp,
        Some("raw") => StreamTransport::Raw,
        Some("icmp") => StreamTransport::Icmp,
        Some(other) => bail!("unknown listener transport `{other}`"),
        None => bail!("`listener.transport` is required"),
    };
    let tls = map
        .get("tls")
        .filter(|value| !value.is_null())
        .map(parse_tls_server)
        .transpose()?;
    let auth = map
        .get("auth")
        .filter(|value| !value.is_null())
        .map(parse_auth)
        .transpose()?;
    Ok(StreamListen {
        transport,
        address: string(map, &["address"]),
        port: integer::<u16>(map, &["port"])?,
        tls,
        auth,
        max_frame: integer::<u32>(map, &["max_frame", "max-frame"])?,
        idle_timeout_seconds: integer::<u32>(
            map,
            &["idle_timeout_seconds", "idle-timeout-seconds"],
        )?,
    })
}

fn string_list(value: Option<&Json>) -> Result<Vec<String>> {
    match value {
        None | Some(Json::Null) => Ok(Vec::new()),
        Some(value) => serde_json::from_value::<Vec<String>>(value.clone())
            .context("expected an array of strings"),
    }
}
