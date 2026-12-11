//! Host-side dispatcher for the worker's `HostApi` RPCs.
//!
//! The host is the only process with the database and the network. Each RPC
//! carries the ambient user of the guest call; the dispatcher binds it on the
//! `RealHostApi` before invoking the method, so authorization is the same one
//! an in-process app would get.

use std::sync::Arc;

use anyhow::{Context, Result};
use ferris_wasm::{
    CertUsage, ClientAuth, DnsRecord, DnsRecordType, DnsSoa, DnsZone, DocAggregateSpec, DocOp,
    HostApi, ListDocsQuery, ListenerTransport, OutboundHttpRequest, OutboundPolicy,
    OutboundStreamSpec, ProcessSpec, RawSpec, RawTransport, RouteAuth, StreamListenerSpec,
    TlsClient, TlsMaterial, TlsServer, TlsVersion, UdpListenerSpec, UdpSpec, UserContext,
};
use serde::Deserialize;
use serde_json::{Value, json};
use tokio::net::UnixStream;

use crate::protocol::{RpcReply, RpcRequest, read_frame, write_frame};

/// Serve every RPC of one worker until the socket closes.
///
/// # Errors
///
/// The socket fails; a per-call error is returned to the worker, not to this
/// function.
pub async fn serve(mut stream: UnixStream, api: Arc<dyn HostApi>) -> Result<()> {
    loop {
        let request: RpcRequest = match read_frame(&mut stream).await {
            Ok(request) => request,
            Err(_) => break,
        };
        bind_user(api.as_ref(), request.user);
        let reply = match dispatch(api.as_ref(), &request.method, request.params).await {
            Ok(value) => RpcReply::Ok(value),
            Err(error) => RpcReply::Err(format!("{error:#}")),
        };
        api.set_current_user(None);
        write_frame(&mut stream, &reply).await?;
    }
    Ok(())
}

fn bind_user(api: &dyn HostApi, user: Option<UserContext>) {
    api.set_current_user(user.as_ref().map(crate::protocol::user_from_context));
}

fn value_to_tls_material(v: Value) -> Result<TlsMaterial> {
    let obj = v
        .as_object()
        .ok_or_else(|| anyhow::anyhow!("expected tls-material object"))?;
    match obj.get("kind").and_then(Value::as_str) {
        Some("pem") => Ok(TlsMaterial::Pem(
            obj.get("value")
                .and_then(Value::as_str)
                .unwrap_or("")
                .to_string(),
        )),
        Some("secret") => Ok(TlsMaterial::Secret(
            obj.get("value")
                .and_then(Value::as_str)
                .unwrap_or("")
                .to_string(),
        )),
        other => Err(anyhow::anyhow!("unknown tls-material kind `{other:?}`")),
    }
}

fn str_to_tls_version(s: &str) -> Result<TlsVersion> {
    match s {
        "tls12" => Ok(TlsVersion::Tls12),
        "tls13" => Ok(TlsVersion::Tls13),
        other => Err(anyhow::anyhow!("unknown tls-version `{other}`")),
    }
}

fn str_to_client_auth(s: &str) -> Result<ClientAuth> {
    match s {
        "none" => Ok(ClientAuth::None),
        "optional" => Ok(ClientAuth::Optional),
        "required" => Ok(ClientAuth::Required),
        other => Err(anyhow::anyhow!("unknown client-auth `{other}`")),
    }
}

fn value_to_route_auth(v: Value) -> Result<RouteAuth> {
    let obj = v
        .as_object()
        .ok_or_else(|| anyhow::anyhow!("expected route-auth object"))?;
    match obj.get("kind").and_then(Value::as_str) {
        Some("none") => Ok(RouteAuth::None),
        Some("session") => Ok(RouteAuth::Session),
        Some("capability") => Ok(RouteAuth::Capability(
            obj.get("name")
                .and_then(Value::as_str)
                .unwrap_or("")
                .to_string(),
        )),
        other => Err(anyhow::anyhow!("unknown route-auth kind `{other:?}`")),
    }
}

fn value_to_tls_client(v: Value) -> Result<TlsClient> {
    let o = v
        .as_object()
        .ok_or_else(|| anyhow::anyhow!("expected tls-client object"))?;
    let cert = match o.get("cert") {
        Some(Value::Null) | None => None,
        Some(x) => Some(value_to_tls_material(x.clone())?),
    };
    let key = match o.get("key") {
        Some(Value::Null) | None => None,
        Some(x) => Some(value_to_tls_material(x.clone())?),
    };
    let ca = match o.get("ca") {
        Some(Value::Null) | None => None,
        Some(x) => Some(value_to_tls_material(x.clone())?),
    };
    let server_name = o
        .get("server_name")
        .and_then(Value::as_str)
        .map(str::to_string);
    let alpn = o
        .get("alpn")
        .and_then(Value::as_array)
        .map(|a| {
            a.iter()
                .filter_map(Value::as_str)
                .map(str::to_string)
                .collect()
        })
        .unwrap_or_default();
    let min_version = str_to_tls_version(
        o.get("min_version")
            .and_then(Value::as_str)
            .unwrap_or("tls12"),
    )?;
    let verify = o.get("verify").and_then(Value::as_bool).unwrap_or(true);
    Ok(TlsClient {
        cert,
        key,
        ca,
        server_name,
        alpn,
        min_version,
        verify,
    })
}

fn value_to_tls_server(v: Value) -> Result<TlsServer> {
    let o = v
        .as_object()
        .ok_or_else(|| anyhow::anyhow!("expected tls-server object"))?;
    let cert = value_to_tls_material(o.get("cert").cloned().unwrap_or(Value::Null))?;
    let key = value_to_tls_material(o.get("key").cloned().unwrap_or(Value::Null))?;
    let ca = match o.get("ca") {
        Some(Value::Null) | None => None,
        Some(x) => Some(value_to_tls_material(x.clone())?),
    };
    let client_auth = str_to_client_auth(
        o.get("client_auth")
            .and_then(Value::as_str)
            .unwrap_or("none"),
    )?;
    let sni = o
        .get("sni")
        .and_then(Value::as_array)
        .map(|a| {
            a.iter()
                .filter_map(Value::as_str)
                .map(str::to_string)
                .collect()
        })
        .unwrap_or_default();
    let alpn = o
        .get("alpn")
        .and_then(Value::as_array)
        .map(|a| {
            a.iter()
                .filter_map(Value::as_str)
                .map(str::to_string)
                .collect()
        })
        .unwrap_or_default();
    let min_version = str_to_tls_version(
        o.get("min_version")
            .and_then(Value::as_str)
            .unwrap_or("tls12"),
    )?;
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

fn value_to_outbound_policy(v: Value) -> Result<OutboundPolicy> {
    let o = v
        .as_object()
        .ok_or_else(|| anyhow::anyhow!("expected outbound-policy object"))?;
    let allowed_hosts = o
        .get("allowed_hosts")
        .and_then(Value::as_array)
        .map(|a| {
            a.iter()
                .filter_map(Value::as_str)
                .map(str::to_string)
                .collect()
        })
        .unwrap_or_default();
    let allow_private = o
        .get("allow_private")
        .and_then(Value::as_bool)
        .unwrap_or(false);
    let max_body = o.get("max_body").and_then(Value::as_u64);
    let unrestricted = o
        .get("unrestricted")
        .and_then(Value::as_bool)
        .unwrap_or(false);
    Ok(OutboundPolicy {
        allowed_hosts,
        allow_private,
        max_body,
        unrestricted,
    })
}

fn str_to_listener_transport(s: &str) -> Result<ListenerTransport> {
    match s {
        "websocket" => Ok(ListenerTransport::Websocket),
        "tcp" => Ok(ListenerTransport::Tcp),
        "tls" => Ok(ListenerTransport::Tls),
        "udp" => Ok(ListenerTransport::Udp),
        "raw" => Ok(ListenerTransport::Raw),
        "icmp" => Ok(ListenerTransport::Icmp),
        other => Err(anyhow::anyhow!("unknown listener-transport `{other}`")),
    }
}

fn str_to_raw_transport(s: &str) -> Result<RawTransport> {
    match s {
        "raw" => Ok(RawTransport::Raw),
        "icmp" => Ok(RawTransport::Icmp),
        other => Err(anyhow::anyhow!("unknown raw-transport `{other}`")),
    }
}

fn str_to_dns_record_type(s: &str) -> Result<DnsRecordType> {
    match s {
        "a" => Ok(DnsRecordType::A),
        "aaaa" => Ok(DnsRecordType::Aaaa),
        "cname" => Ok(DnsRecordType::Cname),
        "mx" => Ok(DnsRecordType::Mx),
        "txt" => Ok(DnsRecordType::Txt),
        "srv" => Ok(DnsRecordType::Srv),
        "ptr" => Ok(DnsRecordType::Ptr),
        "ns" => Ok(DnsRecordType::Ns),
        "soa" => Ok(DnsRecordType::Soa),
        other => Err(anyhow::anyhow!("unknown dns-record-type `{other}`")),
    }
}

fn value_to_dns_record(v: Value) -> Result<DnsRecord> {
    let o = v
        .as_object()
        .ok_or_else(|| anyhow::anyhow!("expected dns-record object"))?;
    Ok(DnsRecord {
        name: o
            .get("name")
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_string(),
        record_type: str_to_dns_record_type(
            o.get("record_type").and_then(Value::as_str).unwrap_or("a"),
        )?,
        ttl: u32::try_from(o.get("ttl").and_then(Value::as_u64).unwrap_or(0))
            .context("dns record ttl is out of range")?,
        data: o
            .get("data")
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_string(),
        priority: o
            .get("priority")
            .and_then(Value::as_u64)
            .map(u16::try_from)
            .transpose()
            .context("dns record priority is out of range")?,
    })
}

fn value_to_dns_soa(v: Value) -> Result<DnsSoa> {
    let o = v
        .as_object()
        .ok_or_else(|| anyhow::anyhow!("expected dns-soa object"))?;
    Ok(DnsSoa {
        primary_ns: o
            .get("primary_ns")
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_string(),
        admin: o
            .get("admin")
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_string(),
        serial: u32::try_from(o.get("serial").and_then(Value::as_u64).unwrap_or(0))
            .context("dns soa serial is out of range")?,
        refresh: u32::try_from(o.get("refresh").and_then(Value::as_u64).unwrap_or(0))
            .context("dns soa refresh is out of range")?,
        retry: u32::try_from(o.get("retry").and_then(Value::as_u64).unwrap_or(0))
            .context("dns soa retry is out of range")?,
        expire: u32::try_from(o.get("expire").and_then(Value::as_u64).unwrap_or(0))
            .context("dns soa expire is out of range")?,
        minimum_ttl: u32::try_from(o.get("minimum_ttl").and_then(Value::as_u64).unwrap_or(0))
            .context("dns soa minimum_ttl is out of range")?,
    })
}

#[allow(clippy::too_many_lines)]
async fn dispatch(api: &dyn HostApi, method: &str, params: Value) -> Result<Value> {
    match method {
        "docstore_list" => {
            #[derive(Deserialize)]
            struct Args {
                doctype: String,
                query: ListDocsQuery,
            }
            let args: Args = serde_json::from_value(params)?;
            Ok(serde_json::to_value(
                api.docstore_list(&args.doctype, &args.query).await?,
            )?)
        }
        "docstore_list_json" => {
            #[derive(Deserialize)]
            struct Args {
                doctype: String,
                request: String,
            }
            let args: Args = serde_json::from_value(params)?;
            Ok(Value::String(
                api.docstore_list_json(&args.doctype, &args.request).await?,
            ))
        }
        "docstore_get" => {
            #[derive(Deserialize)]
            struct Args {
                doctype: String,
                name: String,
            }
            let args: Args = serde_json::from_value(params)?;
            Ok(serde_json::to_value(
                api.docstore_get(&args.doctype, &args.name).await?,
            )?)
        }
        "docstore_get_many" => {
            #[derive(Deserialize)]
            struct Args {
                doctype: String,
                names: Vec<String>,
            }
            let args: Args = serde_json::from_value(params)?;
            Ok(serde_json::to_value(
                api.docstore_get_many(&args.doctype, &args.names).await?,
            )?)
        }
        "docstore_create" => {
            #[derive(Deserialize)]
            struct Args {
                doctype: String,
                data: String,
            }
            let args: Args = serde_json::from_value(params)?;
            Ok(serde_json::to_value(
                api.docstore_create(&args.doctype, &args.data).await?,
            )?)
        }
        "docstore_upsert" => {
            #[derive(Deserialize)]
            struct Args {
                doctype: String,
                data: String,
            }
            let args: Args = serde_json::from_value(params)?;
            Ok(serde_json::to_value(
                api.docstore_upsert(&args.doctype, &args.data).await?,
            )?)
        }
        "docstore_update" => {
            #[derive(Deserialize)]
            struct Args {
                doctype: String,
                name: String,
                data: String,
            }
            let args: Args = serde_json::from_value(params)?;
            Ok(serde_json::to_value(
                api.docstore_update(&args.doctype, &args.name, &args.data)
                    .await?,
            )?)
        }
        "docstore_delete" => {
            #[derive(Deserialize)]
            struct Args {
                doctype: String,
                name: String,
            }
            let args: Args = serde_json::from_value(params)?;
            api.docstore_delete(&args.doctype, &args.name).await?;
            Ok(Value::Null)
        }
        "docstore_count" => {
            #[derive(Deserialize)]
            struct Args {
                doctype: String,
                query: ListDocsQuery,
            }
            let args: Args = serde_json::from_value(params)?;
            Ok(json!(api.docstore_count(&args.doctype, &args.query).await?))
        }
        "docstore_aggregate" => {
            #[derive(Deserialize)]
            struct Args {
                doctype: String,
                query: ListDocsQuery,
                group_by: Vec<String>,
                aggregates: Vec<DocAggregateSpec>,
            }
            let args: Args = serde_json::from_value(params)?;
            Ok(serde_json::to_value(
                api.docstore_aggregate(
                    &args.doctype,
                    &args.query,
                    &args.group_by,
                    &args.aggregates,
                )
                .await?,
            )?)
        }
        "docstore_apply" => {
            #[derive(Deserialize)]
            struct Args {
                ops: Vec<DocOp>,
            }
            let args: Args = serde_json::from_value(params)?;
            Ok(serde_json::to_value(api.docstore_apply(&args.ops).await?)?)
        }
        "docstore_apply_scoped" => {
            #[derive(Deserialize)]
            struct Scope {
                app: String,
                key: String,
                payload_hash: String,
                ttl_seconds: i64,
            }
            #[derive(Deserialize)]
            struct Args {
                ops: Vec<DocOp>,
                scope: Option<Scope>,
            }
            let args: Args = serde_json::from_value(params)?;
            let scope = args.scope.map(|scope| ferris_document::AppCommandScope {
                app: scope.app,
                key: scope.key,
                payload_hash: scope.payload_hash,
                ttl_seconds: scope.ttl_seconds,
            });
            Ok(serde_json::to_value(
                api.docstore_apply_scoped(&args.ops, scope.as_ref()).await?,
            )?)
        }
        "docstore_doctype_json" => {
            #[derive(Deserialize)]
            struct Args {
                doctype: String,
            }
            let args: Args = serde_json::from_value(params)?;
            Ok(Value::String(
                api.docstore_doctype_json(&args.doctype).await?,
            ))
        }
        "field_types" => Ok(serde_json::to_value(api.field_types().await)?),
        "pubsub_publish" => {
            #[derive(Deserialize)]
            struct Args {
                channel: String,
                event_type: String,
                payload: String,
            }
            let args: Args = serde_json::from_value(params)?;
            api.pubsub_publish(&args.channel, &args.event_type, &args.payload)
                .await?;
            Ok(Value::Null)
        }
        "notification_send" => {
            #[derive(Deserialize)]
            struct Args {
                to: String,
                channel: String,
                title: String,
                message: String,
            }
            let args: Args = serde_json::from_value(params)?;
            api.notification_send(&args.to, &args.channel, &args.title, &args.message)
                .await?;
            Ok(Value::Null)
        }
        "execution_context" => Ok(serde_json::to_value(api.execution_context().await?)?),
        "log" => {
            #[derive(Deserialize)]
            struct Args {
                app: String,
                level: String,
                message: String,
            }
            let args: Args = serde_json::from_value(params)?;
            api.log(&args.app, &args.level, &args.message).await?;
            Ok(Value::Null)
        }
        "naming_next" => {
            #[derive(Deserialize)]
            struct Args {
                series: String,
            }
            let args: Args = serde_json::from_value(params)?;
            Ok(Value::String(api.naming_next(&args.series).await?))
        }
        "session_current" => Ok(serde_json::to_value(api.session_current().await?)?),
        "session_can" => {
            #[derive(Deserialize)]
            struct Args {
                doctype: String,
                action: String,
                name: Option<String>,
            }
            let args: Args = serde_json::from_value(params)?;
            Ok(json!(
                api.session_can(&args.doctype, &args.action, args.name.as_deref())
                    .await?
            ))
        }
        "config_get" => {
            #[derive(Deserialize)]
            struct Args {
                plugin: String,
                key: String,
            }
            let args: Args = serde_json::from_value(params)?;
            Ok(serde_json::to_value(
                api.config_get(&args.plugin, &args.key).await?,
            )?)
        }
        "config_set" => {
            #[derive(Deserialize)]
            struct Args {
                plugin: String,
                key: String,
                value: String,
            }
            let args: Args = serde_json::from_value(params)?;
            api.config_set(&args.plugin, &args.key, &args.value).await?;
            Ok(Value::Null)
        }
        "config_list" => {
            #[derive(Deserialize)]
            struct Args {
                plugin: String,
            }
            let args: Args = serde_json::from_value(params)?;
            Ok(serde_json::to_value(api.config_list(&args.plugin).await?)?)
        }
        "config_delete" => {
            #[derive(Deserialize)]
            struct Args {
                plugin: String,
                key: String,
            }
            let args: Args = serde_json::from_value(params)?;
            api.config_delete(&args.plugin, &args.key).await?;
            Ok(Value::Null)
        }
        "cache_get" => {
            #[derive(Deserialize)]
            struct Args {
                app: String,
                key: String,
            }
            let args: Args = serde_json::from_value(params)?;
            Ok(serde_json::to_value(
                api.cache_get(&args.app, &args.key).await?,
            )?)
        }
        "cache_set" => {
            #[derive(Deserialize)]
            struct Args {
                app: String,
                key: String,
                value: String,
                ttl_seconds: Option<u32>,
            }
            let args: Args = serde_json::from_value(params)?;
            api.cache_set(&args.app, &args.key, &args.value, args.ttl_seconds)
                .await?;
            Ok(Value::Null)
        }
        "cache_delete" => {
            #[derive(Deserialize)]
            struct Args {
                app: String,
                key: String,
            }
            let args: Args = serde_json::from_value(params)?;
            Ok(json!(api.cache_delete(&args.app, &args.key).await?))
        }
        "cache_clear" => {
            #[derive(Deserialize)]
            struct Args {
                app: String,
            }
            let args: Args = serde_json::from_value(params)?;
            api.cache_clear(&args.app).await?;
            Ok(Value::Null)
        }
        "schema_get_doctype" => {
            #[derive(Deserialize)]
            struct Args {
                doctype: String,
            }
            let args: Args = serde_json::from_value(params)?;
            Ok(serde_json::to_value(
                api.schema_get_doctype(&args.doctype).await?,
            )?)
        }
        "schema_list_doctypes" => Ok(serde_json::to_value(api.schema_list_doctypes().await?)?),
        "pki_ca_cert" => Ok(Value::String(api.pki_ca_cert().await?)),
        "pki_is_revoked" => {
            #[derive(Deserialize)]
            struct Args {
                fingerprint: String,
            }
            let args: Args = serde_json::from_value(params)?;
            Ok(json!(api.pki_is_revoked(&args.fingerprint).await?))
        }
        "http_request" => {
            #[derive(Deserialize)]
            struct Args {
                request: OutboundHttpRequest,
            }
            let args: Args = serde_json::from_value(params)?;
            Ok(serde_json::to_value(
                api.http_request(&args.request).await?,
            )?)
        }
        "docstore_create_no_events" => {
            #[derive(Deserialize)]
            struct Args {
                doctype: String,
                data: String,
            }
            let args: Args = serde_json::from_value(params)?;
            Ok(serde_json::to_value(
                api.docstore_create_no_events(&args.doctype, &args.data)
                    .await?,
            )?)
        }
        "docstore_write_no_events" => {
            #[derive(Deserialize)]
            struct Args {
                doctype: String,
                data: String,
            }
            let args: Args = serde_json::from_value(params)?;
            Ok(serde_json::to_value(
                api.docstore_write_no_events(&args.doctype, &args.data)
                    .await?,
            )?)
        }
        "docstore_update_no_events" => {
            #[derive(Deserialize)]
            struct Args {
                doctype: String,
                name: String,
                data: String,
            }
            let args: Args = serde_json::from_value(params)?;
            Ok(serde_json::to_value(
                api.docstore_update_no_events(&args.doctype, &args.name, &args.data)
                    .await?,
            )?)
        }
        "docstore_delete_no_events" => {
            #[derive(Deserialize)]
            struct Args {
                doctype: String,
                name: String,
            }
            let args: Args = serde_json::from_value(params)?;
            api.docstore_delete_no_events(&args.doctype, &args.name)
                .await?;
            Ok(Value::Null)
        }
        "docstore_bulk_create" => {
            #[derive(Deserialize)]
            struct Args {
                doctype: String,
                records: Vec<String>,
            }
            let args: Args = serde_json::from_value(params)?;
            Ok(serde_json::to_value(
                api.docstore_bulk_create(&args.doctype, &args.records)
                    .await?,
            )?)
        }
        "docstore_bulk_create_no_events" => {
            #[derive(Deserialize)]
            struct Args {
                doctype: String,
                records: Vec<String>,
            }
            let args: Args = serde_json::from_value(params)?;
            Ok(serde_json::to_value(
                api.docstore_bulk_create_no_events(&args.doctype, &args.records)
                    .await?,
            )?)
        }
        "docstore_rename" => {
            #[derive(Deserialize)]
            struct Args {
                doctype: String,
                name: String,
                new_name: String,
            }
            let args: Args = serde_json::from_value(params)?;
            Ok(serde_json::to_value(
                api.docstore_rename(&args.doctype, &args.name, &args.new_name)
                    .await?,
            )?)
        }
        "docstore_set_docstatus" => {
            #[derive(Deserialize)]
            struct Args {
                doctype: String,
                name: String,
                action: String,
            }
            let args: Args = serde_json::from_value(params)?;
            Ok(serde_json::to_value(
                api.docstore_set_docstatus(&args.doctype, &args.name, &args.action)
                    .await?,
            )?)
        }
        "session_can_many" => {
            #[derive(Deserialize)]
            struct Args {
                checks: Vec<(String, String, Option<String>)>,
            }
            let args: Args = serde_json::from_value(params)?;
            Ok(json!(api.session_can_many(&args.checks).await?))
        }
        "scheduler_schedule" => {
            #[derive(Deserialize)]
            struct Args {
                plugin: String,
                record: String,
            }
            let args: Args = serde_json::from_value(params)?;
            Ok(Value::String(
                api.scheduler_schedule(&args.plugin, &args.record).await?,
            ))
        }
        "scheduler_enqueue" => {
            #[derive(Deserialize)]
            struct Args {
                plugin: String,
                job_type: String,
                payload: String,
            }
            let args: Args = serde_json::from_value(params)?;
            api.scheduler_enqueue(&args.plugin, &args.job_type, &args.payload)
                .await?;
            Ok(Value::Null)
        }
        "scheduler_enqueue_id" => {
            #[derive(Deserialize)]
            struct Args {
                plugin: String,
                job_type: String,
                payload: String,
            }
            let args: Args = serde_json::from_value(params)?;
            Ok(Value::String(
                api.scheduler_enqueue_id(&args.plugin, &args.job_type, &args.payload)
                    .await?,
            ))
        }
        "scheduler_job_status" => {
            #[derive(Deserialize)]
            struct Args {
                plugin: String,
                job_id: String,
            }
            let args: Args = serde_json::from_value(params)?;
            Ok(serde_json::to_value(
                api.scheduler_job_status(&args.plugin, &args.job_id).await?,
            )?)
        }
        "scheduler_cancel" => {
            #[derive(Deserialize)]
            struct Args {
                plugin: String,
                schedule_id: String,
            }
            let args: Args = serde_json::from_value(params)?;
            api.scheduler_cancel(&args.plugin, &args.schedule_id)
                .await?;
            Ok(Value::Null)
        }
        "scheduler_list" => {
            #[derive(Deserialize)]
            struct Args {
                plugin: String,
            }
            let args: Args = serde_json::from_value(params)?;
            Ok(serde_json::to_value(
                api.scheduler_list(&args.plugin).await?,
            )?)
        }
        "process_run" => {
            #[derive(Deserialize)]
            struct Args {
                app: String,
                program: String,
                argv: Vec<String>,
                env: Vec<(String, String)>,
                cwd: Option<String>,
                stdin: Option<Vec<u8>>,
                timeout_ms: Option<u32>,
            }
            let args: Args = serde_json::from_value(params)?;
            let spec = ProcessSpec {
                program: args.program,
                args: args.argv,
                env: args.env,
                cwd: args.cwd,
                stdin: args.stdin,
                timeout_ms: args.timeout_ms,
            };
            let out = api.process_run(&args.app, &spec).await?;
            Ok(json!({
                "status": out.status,
                "stdout": out.stdout,
                "stderr": out.stderr,
                "timed_out": out.timed_out,
            }))
        }
        "process_spawn" => {
            #[derive(Deserialize)]
            struct Args {
                app: String,
                program: String,
                argv: Vec<String>,
                env: Vec<(String, String)>,
                cwd: Option<String>,
                stdin: Option<Vec<u8>>,
                timeout_ms: Option<u32>,
            }
            let args: Args = serde_json::from_value(params)?;
            let spec = ProcessSpec {
                program: args.program,
                args: args.argv,
                env: args.env,
                cwd: args.cwd,
                stdin: args.stdin,
                timeout_ms: args.timeout_ms,
            };
            Ok(Value::String(api.process_spawn(&args.app, &spec).await?))
        }
        "process_wait" => {
            #[derive(Deserialize)]
            struct Args {
                app: String,
                process_id: String,
            }
            let args: Args = serde_json::from_value(params)?;
            let out = api.process_wait(&args.app, &args.process_id).await?;
            Ok(json!({
                "status": out.status,
                "stdout": out.stdout,
                "stderr": out.stderr,
                "timed_out": out.timed_out,
            }))
        }
        "process_kill" => {
            #[derive(Deserialize)]
            struct Args {
                app: String,
                process_id: String,
            }
            let args: Args = serde_json::from_value(params)?;
            api.process_kill(&args.app, &args.process_id).await?;
            Ok(Value::Null)
        }
        "pki_sign_csr" => {
            #[derive(Deserialize)]
            struct Args {
                plugin: String,
                csr_der_b64: String,
                ttl_seconds: u32,
            }
            let args: Args = serde_json::from_value(params)?;
            Ok(Value::String(
                api.pki_sign_csr(&args.plugin, &args.csr_der_b64, args.ttl_seconds)
                    .await?,
            ))
        }
        "pki_sign_csr_usage" => {
            #[derive(Deserialize)]
            struct Args {
                plugin: String,
                csr_der_b64: String,
                ttl_seconds: u32,
                usage: String,
            }
            let args: Args = serde_json::from_value(params)?;
            let usage = match args.usage.as_str() {
                "client" => CertUsage::Client,
                "server" => CertUsage::Server,
                other => anyhow::bail!("unknown cert usage `{other}`"),
            };
            Ok(Value::String(
                api.pki_sign_csr_usage(&args.plugin, &args.csr_der_b64, args.ttl_seconds, usage)
                    .await?,
            ))
        }
        "pki_revoke" => {
            #[derive(Deserialize)]
            struct Args {
                plugin: String,
                fingerprint: String,
            }
            let args: Args = serde_json::from_value(params)?;
            api.pki_revoke(&args.plugin, &args.fingerprint).await?;
            Ok(Value::Null)
        }
        "streams_info" => {
            #[derive(Deserialize)]
            struct Args {
                stream_id: String,
            }
            let args: Args = serde_json::from_value(params)?;
            Ok(serde_json::to_value(
                api.streams_info(&args.stream_id).await?,
            )?)
        }
        "streams_state" => {
            #[derive(Deserialize)]
            struct Args {
                stream_id: String,
            }
            let args: Args = serde_json::from_value(params)?;
            Ok(serde_json::to_value(
                api.streams_state(&args.stream_id).await?,
            )?)
        }
        "streams_set_state" => {
            #[derive(Deserialize)]
            struct Args {
                stream_id: String,
                pending: Vec<u8>,
            }
            let args: Args = serde_json::from_value(params)?;
            api.streams_set_state(&args.stream_id, &args.pending)
                .await?;
            Ok(Value::Null)
        }
        "streams_connect" => {
            #[derive(Deserialize)]
            struct Args {
                app: String,
                transport: String,
                uri: String,
                address: Option<String>,
                port: Option<u16>,
                tls: Option<Value>,
                policy: Option<Value>,
                max_frame: Option<u32>,
                idle_timeout_seconds: Option<u32>,
            }
            let args: Args = serde_json::from_value(params)?;
            let transport = str_to_listener_transport(&args.transport)?;
            let tls = args.tls.map(value_to_tls_client).transpose()?;
            let policy = args.policy.map(value_to_outbound_policy).transpose()?;
            let spec = OutboundStreamSpec {
                transport,
                uri: args.uri,
                address: args.address,
                port: args.port,
                tls,
                policy,
                max_frame: args.max_frame,
                idle_timeout_seconds: args.idle_timeout_seconds,
            };
            Ok(Value::String(api.streams_connect(&args.app, &spec).await?))
        }
        "streams_listen" => {
            #[derive(Deserialize)]
            struct Args {
                app: String,
                transport: String,
                address: Option<String>,
                port: Option<u16>,
                tls: Option<Value>,
                auth: Option<Value>,
                max_frame: Option<u32>,
                idle_timeout_seconds: Option<u32>,
            }
            let args: Args = serde_json::from_value(params)?;
            let transport = str_to_listener_transport(&args.transport)?;
            let tls = args.tls.map(value_to_tls_server).transpose()?;
            let auth = args.auth.map(value_to_route_auth).transpose()?;
            let spec = StreamListenerSpec {
                transport,
                address: args.address,
                port: args.port,
                tls,
                auth,
                max_frame: args.max_frame,
                idle_timeout_seconds: args.idle_timeout_seconds,
            };
            Ok(Value::String(api.streams_listen(&args.app, &spec).await?))
        }
        "streams_send" => {
            #[derive(Deserialize)]
            struct Args {
                app: String,
                stream_id: String,
                bytes: Vec<u8>,
            }
            let args: Args = serde_json::from_value(params)?;
            api.streams_send(&args.app, &args.stream_id, &args.bytes)
                .await?;
            Ok(Value::Null)
        }
        "streams_close" => {
            #[derive(Deserialize)]
            struct Args {
                app: String,
                stream_id: String,
            }
            let args: Args = serde_json::from_value(params)?;
            api.streams_close(&args.app, &args.stream_id).await?;
            Ok(Value::Null)
        }
        "udp_connect" => {
            #[derive(Deserialize)]
            struct Args {
                app: String,
                address: String,
                port: Option<u16>,
                local_address: Option<String>,
                local_port: Option<u16>,
                broadcast: bool,
                ttl: Option<u8>,
            }
            let args: Args = serde_json::from_value(params)?;
            let spec = UdpSpec {
                address: args.address,
                port: args.port,
                local_address: args.local_address,
                local_port: args.local_port,
                broadcast: args.broadcast,
                ttl: args.ttl,
            };
            Ok(Value::String(api.udp_connect(&args.app, &spec).await?))
        }
        "udp_listen" => {
            #[derive(Deserialize)]
            struct Args {
                app: String,
                address: Option<String>,
                port: Option<u16>,
                broadcast: bool,
                max_datagram: Option<u32>,
            }
            let args: Args = serde_json::from_value(params)?;
            let spec = UdpListenerSpec {
                address: args.address,
                port: args.port,
                broadcast: args.broadcast,
                max_datagram: args.max_datagram,
            };
            Ok(Value::String(api.udp_listen(&args.app, &spec).await?))
        }
        "udp_send" => {
            #[derive(Deserialize)]
            struct Args {
                app: String,
                stream_id: String,
                datagram: Vec<u8>,
                peer: Option<String>,
            }
            let args: Args = serde_json::from_value(params)?;
            api.udp_send(
                &args.app,
                &args.stream_id,
                &args.datagram,
                args.peer.as_deref(),
            )
            .await?;
            Ok(Value::Null)
        }
        "udp_close" => {
            #[derive(Deserialize)]
            struct Args {
                app: String,
                stream_id: String,
            }
            let args: Args = serde_json::from_value(params)?;
            api.udp_close(&args.app, &args.stream_id).await?;
            Ok(Value::Null)
        }
        "raw_open" => {
            #[derive(Deserialize)]
            struct Args {
                app: String,
                transport: String,
                address: Option<String>,
                port: Option<u16>,
                ip_protocol: Option<u8>,
            }
            let args: Args = serde_json::from_value(params)?;
            let transport = str_to_raw_transport(&args.transport)?;
            let spec = RawSpec {
                transport,
                address: args.address,
                port: args.port,
                ip_protocol: args.ip_protocol,
            };
            Ok(Value::String(api.raw_open(&args.app, &spec).await?))
        }
        "raw_send" => {
            #[derive(Deserialize)]
            struct Args {
                app: String,
                stream_id: String,
                packet: Vec<u8>,
                destination: Option<String>,
            }
            let args: Args = serde_json::from_value(params)?;
            api.raw_send(
                &args.app,
                &args.stream_id,
                &args.packet,
                args.destination.as_deref(),
            )
            .await?;
            Ok(Value::Null)
        }
        "raw_close" => {
            #[derive(Deserialize)]
            struct Args {
                app: String,
                stream_id: String,
            }
            let args: Args = serde_json::from_value(params)?;
            api.raw_close(&args.app, &args.stream_id).await?;
            Ok(Value::Null)
        }
        "dns_serve" => {
            #[derive(Deserialize)]
            struct Args {
                app: String,
                origin: String,
                address: Option<String>,
                port: Option<u16>,
                records: Vec<Value>,
                soa: Option<Value>,
            }
            let args: Args = serde_json::from_value(params)?;
            let records = args
                .records
                .into_iter()
                .map(value_to_dns_record)
                .collect::<Result<Vec<_>>>()?;
            let soa = args.soa.map(value_to_dns_soa).transpose()?;
            let zone = DnsZone {
                origin: args.origin,
                address: args.address,
                port: args.port,
                records,
                soa,
            };
            Ok(Value::String(api.dns_serve(&args.app, &zone).await?))
        }
        "dns_update" => {
            #[derive(Deserialize)]
            struct Args {
                app: String,
                listener_id: String,
                origin: String,
                address: Option<String>,
                port: Option<u16>,
                records: Vec<Value>,
                soa: Option<Value>,
            }
            let args: Args = serde_json::from_value(params)?;
            let records = args
                .records
                .into_iter()
                .map(value_to_dns_record)
                .collect::<Result<Vec<_>>>()?;
            let soa = args.soa.map(value_to_dns_soa).transpose()?;
            let zone = DnsZone {
                origin: args.origin,
                address: args.address,
                port: args.port,
                records,
                soa,
            };
            api.dns_update(&args.app, &args.listener_id, &zone).await?;
            Ok(Value::Null)
        }
        "dns_stop" => {
            #[derive(Deserialize)]
            struct Args {
                app: String,
                listener_id: String,
            }
            let args: Args = serde_json::from_value(params)?;
            api.dns_stop(&args.app, &args.listener_id).await?;
            Ok(Value::Null)
        }
        other => anyhow::bail!("RPC method `{other}` is not implemented by the host"),
    }
}

/// Build a `RealHostApi` over a database, for the supervisor.
///
/// `scheduler` is the runtime the process already installed, if any. Passing
/// `None` is honest: `scheduler.schedule` then answers `Unsupported` instead of
/// building a second cron engine over the same database (the duplicate the
/// audit found). A caller that owns a scheduler passes its handle.
///
/// # Errors
///
/// The database cannot be opened.
pub fn host_api(
    db: ferris_db::Db,
    scheduler: Option<Arc<dyn ferris_core::ports::SchedulerRuntime>>,
) -> Result<Arc<dyn HostApi>> {
    ferris_schema::doctypes::register_doctypes();
    let api = ferris_wasm::RealHostApi::new(db);
    let api = match scheduler {
        Some(runtime) => api.with_scheduler_runtime(runtime),
        None => api,
    };
    Ok(Arc::new(api))
}
