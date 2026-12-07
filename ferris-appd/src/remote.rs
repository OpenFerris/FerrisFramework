//! Worker-side [`HostApi`] that forwards every implemented import to the host
//! over the RPC socket.
//!
//! The worker keeps no database and no network credentials: the host owns the
//! only `RealHostApi`, binds the caller from the request and answers with the
//! same `DocRecord`/`DocPage` shapes the in-process host uses. Methods not in
//! the phase-1 table fall back to the trait's `unsupported` default.

use std::path::Path;

use anyhow::{Context, Result};
use async_trait::async_trait;
use ferris_document::AppCommandScope;
use ferris_wasm::host::HostApi;
use ferris_wasm::{
    CertUsage, ClientAuth, DnsRecord, DnsRecordType, DnsSoa, DnsZone, DocAggregateRow,
    DocAggregateSpec, DocOp, DocRecord, ExecutionContext, JobState, ListDocsQuery,
    OutboundHttpRequest, OutboundHttpResponse, OutboundPolicy, OutboundStreamSpec, ProcessOutput,
    ProcessSpec, RawSpec, RouteAuth, ScheduleInfo, SchemaDoctypeMeta, StreamInfo,
    StreamListenerSpec, TlsClient, TlsMaterial, TlsServer, TlsVersion, UdpListenerSpec, UdpSpec,
    UserContext,
};
use serde_json::{Value, json};
use tokio::net::UnixStream;
use tokio::sync::Mutex;

use crate::protocol::{RpcReply, RpcRequest, read_frame, write_frame};

#[derive(serde::Deserialize)]
struct ProcessOutputDto {
    status: i32,
    stdout: Vec<u8>,
    stderr: Vec<u8>,
    timed_out: bool,
}

impl From<ProcessOutputDto> for ProcessOutput {
    fn from(dto: ProcessOutputDto) -> Self {
        Self {
            status: dto.status,
            stdout: dto.stdout,
            stderr: dto.stderr,
            timed_out: dto.timed_out,
        }
    }
}

fn tls_material_to_value(m: &TlsMaterial) -> Value {
    match m {
        TlsMaterial::Pem(p) => json!({ "kind": "pem", "value": p.as_str() }),
        TlsMaterial::Secret(p) => json!({ "kind": "secret", "value": p.as_str() }),
    }
}

fn tls_version_to_str(v: TlsVersion) -> &'static str {
    match v {
        TlsVersion::Tls12 => "tls12",
        TlsVersion::Tls13 => "tls13",
    }
}

fn client_auth_to_str(a: ClientAuth) -> &'static str {
    match a {
        ClientAuth::None => "none",
        ClientAuth::Optional => "optional",
        ClientAuth::Required => "required",
    }
}

fn route_auth_to_value(r: &RouteAuth) -> Value {
    match r {
        RouteAuth::None => json!({ "kind": "none" }),
        RouteAuth::Session => json!({ "kind": "session" }),
        RouteAuth::Capability(c) => json!({ "kind": "capability", "name": c }),
    }
}

fn tls_client_to_value(t: &TlsClient) -> Value {
    json!({
        "cert": t.cert.as_ref().map(tls_material_to_value),
        "key": t.key.as_ref().map(tls_material_to_value),
        "ca": t.ca.as_ref().map(tls_material_to_value),
        "server_name": t.server_name,
        "alpn": t.alpn,
        "min_version": tls_version_to_str(t.min_version),
        "verify": t.verify,
    })
}

fn tls_server_to_value(t: &TlsServer) -> Value {
    json!({
        "cert": tls_material_to_value(&t.cert),
        "key": tls_material_to_value(&t.key),
        "ca": t.ca.as_ref().map(tls_material_to_value),
        "client_auth": client_auth_to_str(t.client_auth),
        "sni": t.sni,
        "alpn": t.alpn,
        "min_version": tls_version_to_str(t.min_version),
    })
}

fn outbound_policy_to_value(p: &OutboundPolicy) -> Value {
    json!({
        "allowed_hosts": p.allowed_hosts,
        "allow_private": p.allow_private,
        "max_body": p.max_body,
        "unrestricted": p.unrestricted,
    })
}

fn dns_record_type_to_str(t: DnsRecordType) -> &'static str {
    t.name()
}

fn dns_record_to_value(r: &DnsRecord) -> Value {
    json!({
        "name": r.name,
        "record_type": dns_record_type_to_str(r.record_type),
        "ttl": r.ttl,
        "data": r.data,
        "priority": r.priority,
    })
}

fn dns_soa_to_value(s: &DnsSoa) -> Value {
    json!({
        "primary_ns": s.primary_ns,
        "admin": s.admin,
        "serial": s.serial,
        "refresh": s.refresh,
        "retry": s.retry,
        "expire": s.expire,
        "minimum_ttl": s.minimum_ttl,
    })
}

/// A `HostApi` whose methods are calls to the host process.
pub struct RemoteHostApi {
    stream: Mutex<UnixStream>,
    user: std::sync::Mutex<Option<UserContext>>,
}

impl RemoteHostApi {
    /// Connect to the supervisor's RPC socket.
    ///
    /// # Errors
    ///
    /// The socket cannot be opened.
    pub async fn connect(path: &Path) -> Result<Self> {
        let stream = UnixStream::connect(path)
            .await
            .with_context(|| format!("connect to host RPC at {}", path.display()))?;
        Ok(Self {
            stream: Mutex::new(stream),
            user: std::sync::Mutex::new(None),
        })
    }

    #[allow(clippy::significant_drop_tightening)]
    async fn call<T: serde::de::DeserializeOwned>(&self, method: &str, params: Value) -> Result<T> {
        let user = {
            let guard = self
                .user
                .lock()
                .unwrap_or_else(std::sync::PoisonError::into_inner);
            guard.clone()
        };
        let mut stream = self.stream.lock().await;
        write_frame(
            &mut *stream,
            &RpcRequest {
                method: method.to_string(),
                params,
                user,
            },
        )
        .await?;
        let reply: RpcReply = read_frame(&mut *stream).await?;
        reply.into_result()
    }
}

#[async_trait]
impl HostApi for RemoteHostApi {
    async fn docstore_list(&self, doctype: &str, query: &ListDocsQuery) -> Result<Vec<DocRecord>> {
        self.call(
            "docstore_list",
            json!({ "doctype": doctype, "query": query }),
        )
        .await
    }

    async fn docstore_list_json(&self, doctype: &str, request: &str) -> Result<String> {
        self.call(
            "docstore_list_json",
            json!({ "doctype": doctype, "request": request }),
        )
        .await
    }

    async fn docstore_get(&self, doctype: &str, name: &str) -> Result<DocRecord> {
        self.call("docstore_get", json!({ "doctype": doctype, "name": name }))
            .await
    }

    async fn docstore_get_many(&self, doctype: &str, names: &[String]) -> Result<Vec<DocRecord>> {
        self.call(
            "docstore_get_many",
            json!({ "doctype": doctype, "names": names }),
        )
        .await
    }

    async fn docstore_create(&self, doctype: &str, data: &str) -> Result<DocRecord> {
        self.call(
            "docstore_create",
            json!({ "doctype": doctype, "data": data }),
        )
        .await
    }

    async fn docstore_upsert(&self, doctype: &str, data: &str) -> Result<DocRecord> {
        self.call(
            "docstore_upsert",
            json!({ "doctype": doctype, "data": data }),
        )
        .await
    }

    async fn docstore_update(&self, doctype: &str, name: &str, data: &str) -> Result<DocRecord> {
        self.call(
            "docstore_update",
            json!({ "doctype": doctype, "name": name, "data": data }),
        )
        .await
    }

    async fn docstore_delete(&self, doctype: &str, name: &str) -> Result<()> {
        self.call(
            "docstore_delete",
            json!({ "doctype": doctype, "name": name }),
        )
        .await
    }

    async fn docstore_count(&self, doctype: &str, query: &ListDocsQuery) -> Result<u64> {
        self.call(
            "docstore_count",
            json!({ "doctype": doctype, "query": query }),
        )
        .await
    }

    async fn docstore_aggregate(
        &self,
        doctype: &str,
        query: &ListDocsQuery,
        group_by: &[String],
        aggregates: &[DocAggregateSpec],
    ) -> Result<Vec<DocAggregateRow>> {
        self.call(
            "docstore_aggregate",
            json!({
                "doctype": doctype,
                "query": query,
                "group_by": group_by,
                "aggregates": aggregates,
            }),
        )
        .await
    }

    async fn docstore_apply(&self, ops: &[DocOp]) -> Result<Vec<DocRecord>> {
        self.call("docstore_apply", json!({ "ops": ops })).await
    }

    async fn docstore_apply_scoped(
        &self,
        ops: &[DocOp],
        scope: Option<&AppCommandScope>,
    ) -> Result<Vec<DocRecord>> {
        let scope = scope.map(|scope| {
            json!({
                "app": scope.app,
                "key": scope.key,
                "payload_hash": scope.payload_hash,
                "ttl_seconds": scope.ttl_seconds,
            })
        });
        self.call(
            "docstore_apply_scoped",
            json!({ "ops": ops, "scope": scope }),
        )
        .await
    }

    async fn docstore_doctype_json(&self, doctype: &str) -> Result<String> {
        self.call("docstore_doctype_json", json!({ "doctype": doctype }))
            .await
    }

    async fn field_types(&self) -> Vec<String> {
        self.call("field_types", json!({}))
            .await
            .unwrap_or_default()
    }

    async fn pubsub_publish(&self, channel: &str, event_type: &str, payload: &str) -> Result<()> {
        self.call(
            "pubsub_publish",
            json!({ "channel": channel, "event_type": event_type, "payload": payload }),
        )
        .await
    }

    async fn notification_send(
        &self,
        to: &str,
        channel: &str,
        title: &str,
        message: &str,
    ) -> Result<()> {
        self.call(
            "notification_send",
            json!({ "to": to, "channel": channel, "title": title, "message": message }),
        )
        .await
    }

    async fn execution_context(&self) -> Result<ExecutionContext> {
        self.call("execution_context", json!({})).await
    }

    async fn log(&self, app: &str, level: &str, message: &str) -> Result<()> {
        self.call(
            "log",
            json!({ "app": app, "level": level, "message": message }),
        )
        .await
    }

    async fn naming_next(&self, series: &str) -> Result<String> {
        self.call("naming_next", json!({ "series": series })).await
    }

    async fn session_current(&self) -> Result<UserContext> {
        self.call("session_current", json!({})).await
    }

    async fn session_can(&self, doctype: &str, action: &str, name: Option<&str>) -> Result<bool> {
        self.call(
            "session_can",
            json!({ "doctype": doctype, "action": action, "name": name }),
        )
        .await
    }

    async fn config_get(&self, plugin: &str, key: &str) -> Result<Option<String>> {
        self.call("config_get", json!({ "plugin": plugin, "key": key }))
            .await
    }

    async fn config_set(&self, plugin: &str, key: &str, value: &str) -> Result<()> {
        self.call(
            "config_set",
            json!({ "plugin": plugin, "key": key, "value": value }),
        )
        .await
    }

    async fn config_list(&self, plugin: &str) -> Result<Vec<String>> {
        self.call("config_list", json!({ "plugin": plugin })).await
    }

    async fn config_delete(&self, plugin: &str, key: &str) -> Result<()> {
        self.call("config_delete", json!({ "plugin": plugin, "key": key }))
            .await
    }

    async fn cache_get(&self, app: &str, key: &str) -> Result<Option<String>> {
        self.call("cache_get", json!({ "app": app, "key": key }))
            .await
    }

    async fn cache_set(
        &self,
        app: &str,
        key: &str,
        value: &str,
        ttl_seconds: Option<u32>,
    ) -> Result<()> {
        self.call(
            "cache_set",
            json!({ "app": app, "key": key, "value": value, "ttl_seconds": ttl_seconds }),
        )
        .await
    }

    async fn cache_delete(&self, app: &str, key: &str) -> Result<bool> {
        self.call("cache_delete", json!({ "app": app, "key": key }))
            .await
    }

    async fn cache_clear(&self, app: &str) -> Result<()> {
        self.call("cache_clear", json!({ "app": app })).await
    }

    async fn schema_get_doctype(&self, doctype: &str) -> Result<SchemaDoctypeMeta> {
        self.call("schema_get_doctype", json!({ "doctype": doctype }))
            .await
    }

    async fn schema_list_doctypes(&self) -> Result<Vec<String>> {
        self.call("schema_list_doctypes", json!({})).await
    }

    async fn pki_ca_cert(&self) -> Result<String> {
        self.call("pki_ca_cert", json!({})).await
    }

    async fn pki_is_revoked(&self, fingerprint: &str) -> Result<bool> {
        self.call("pki_is_revoked", json!({ "fingerprint": fingerprint }))
            .await
    }

    async fn http_request(&self, request: &OutboundHttpRequest) -> Result<OutboundHttpResponse> {
        self.call("http_request", json!({ "request": request }))
            .await
    }

    async fn docstore_create_no_events(&self, doctype: &str, data: &str) -> Result<DocRecord> {
        self.call(
            "docstore_create_no_events",
            json!({ "doctype": doctype, "data": data }),
        )
        .await
    }

    async fn docstore_write_no_events(&self, doctype: &str, data: &str) -> Result<DocRecord> {
        self.call(
            "docstore_write_no_events",
            json!({ "doctype": doctype, "data": data }),
        )
        .await
    }

    async fn docstore_update_no_events(
        &self,
        doctype: &str,
        name: &str,
        data: &str,
    ) -> Result<DocRecord> {
        self.call(
            "docstore_update_no_events",
            json!({ "doctype": doctype, "name": name, "data": data }),
        )
        .await
    }

    async fn docstore_delete_no_events(&self, doctype: &str, name: &str) -> Result<()> {
        self.call(
            "docstore_delete_no_events",
            json!({ "doctype": doctype, "name": name }),
        )
        .await
    }

    async fn docstore_bulk_create(
        &self,
        doctype: &str,
        records: &[String],
    ) -> Result<Vec<DocRecord>> {
        self.call(
            "docstore_bulk_create",
            json!({ "doctype": doctype, "records": records }),
        )
        .await
    }

    async fn docstore_bulk_create_no_events(
        &self,
        doctype: &str,
        records: &[String],
    ) -> Result<Vec<DocRecord>> {
        self.call(
            "docstore_bulk_create_no_events",
            json!({ "doctype": doctype, "records": records }),
        )
        .await
    }

    async fn docstore_rename(
        &self,
        doctype: &str,
        name: &str,
        new_name: &str,
    ) -> Result<DocRecord> {
        self.call(
            "docstore_rename",
            json!({ "doctype": doctype, "name": name, "new_name": new_name }),
        )
        .await
    }

    async fn docstore_set_docstatus(
        &self,
        doctype: &str,
        name: &str,
        action: &str,
    ) -> Result<DocRecord> {
        self.call(
            "docstore_set_docstatus",
            json!({ "doctype": doctype, "name": name, "action": action }),
        )
        .await
    }

    async fn session_can_many(
        &self,
        checks: &[(String, String, Option<String>)],
    ) -> Result<Vec<bool>> {
        self.call("session_can_many", json!({ "checks": checks }))
            .await
    }

    async fn scheduler_schedule(&self, plugin: &str, record: &str) -> Result<String> {
        self.call(
            "scheduler_schedule",
            json!({ "plugin": plugin, "record": record }),
        )
        .await
    }

    async fn scheduler_enqueue(&self, plugin: &str, job_type: &str, payload: &str) -> Result<()> {
        self.call(
            "scheduler_enqueue",
            json!({ "plugin": plugin, "job_type": job_type, "payload": payload }),
        )
        .await
    }

    async fn scheduler_enqueue_id(
        &self,
        plugin: &str,
        job_type: &str,
        payload: &str,
    ) -> Result<String> {
        self.call(
            "scheduler_enqueue_id",
            json!({ "plugin": plugin, "job_type": job_type, "payload": payload }),
        )
        .await
    }

    async fn scheduler_job_status(&self, plugin: &str, job_id: &str) -> Result<JobState> {
        self.call(
            "scheduler_job_status",
            json!({ "plugin": plugin, "job_id": job_id }),
        )
        .await
    }

    async fn scheduler_cancel(&self, plugin: &str, schedule_id: &str) -> Result<()> {
        self.call(
            "scheduler_cancel",
            json!({ "plugin": plugin, "schedule_id": schedule_id }),
        )
        .await
    }

    async fn scheduler_list(&self, plugin: &str) -> Result<Vec<ScheduleInfo>> {
        self.call("scheduler_list", json!({ "plugin": plugin }))
            .await
    }

    async fn process_run(&self, app: &str, spec: &ProcessSpec) -> Result<ProcessOutput> {
        let dto: ProcessOutputDto = self
            .call(
                "process_run",
                json!({
                    "app": app,
                    "program": spec.program,
                    "argv": spec.args,
                    "env": spec.env,
                    "cwd": spec.cwd,
                    "stdin": spec.stdin,
                    "timeout_ms": spec.timeout_ms,
                }),
            )
            .await?;
        Ok(dto.into())
    }

    async fn process_spawn(&self, app: &str, spec: &ProcessSpec) -> Result<String> {
        self.call(
            "process_spawn",
            json!({
                "app": app,
                "program": spec.program,
                "args": spec.args,
                "env": spec.env,
                "cwd": spec.cwd,
                "stdin": spec.stdin,
                "timeout_ms": spec.timeout_ms,
            }),
        )
        .await
    }

    async fn process_wait(&self, app: &str, process_id: &str) -> Result<ProcessOutput> {
        let dto: ProcessOutputDto = self
            .call(
                "process_wait",
                json!({ "app": app, "process_id": process_id }),
            )
            .await?;
        Ok(dto.into())
    }

    async fn process_kill(&self, app: &str, process_id: &str) -> Result<()> {
        self.call(
            "process_kill",
            json!({ "app": app, "process_id": process_id }),
        )
        .await
    }

    async fn pki_sign_csr(
        &self,
        plugin: &str,
        csr_der_b64: &str,
        ttl_seconds: u32,
    ) -> Result<String> {
        self.call(
            "pki_sign_csr",
            json!({ "plugin": plugin, "csr_der_b64": csr_der_b64, "ttl_seconds": ttl_seconds }),
        )
        .await
    }

    async fn pki_sign_csr_usage(
        &self,
        plugin: &str,
        csr_der_b64: &str,
        ttl_seconds: u32,
        usage: CertUsage,
    ) -> Result<String> {
        self.call(
            "pki_sign_csr_usage",
            json!({
                "plugin": plugin,
                "csr_der_b64": csr_der_b64,
                "ttl_seconds": ttl_seconds,
                "usage": usage.as_str(),
            }),
        )
        .await
    }

    async fn pki_revoke(&self, plugin: &str, fingerprint: &str) -> Result<()> {
        self.call(
            "pki_revoke",
            json!({ "plugin": plugin, "fingerprint": fingerprint }),
        )
        .await
    }

    async fn streams_info(&self, stream_id: &str) -> Result<StreamInfo> {
        self.call("streams_info", json!({ "stream_id": stream_id }))
            .await
    }

    async fn streams_state(&self, stream_id: &str) -> Result<Vec<u8>> {
        self.call("streams_state", json!({ "stream_id": stream_id }))
            .await
    }

    async fn streams_set_state(&self, stream_id: &str, pending: &[u8]) -> Result<()> {
        self.call(
            "streams_set_state",
            json!({ "stream_id": stream_id, "pending": pending }),
        )
        .await
    }

    async fn streams_connect(&self, app: &str, spec: &OutboundStreamSpec) -> Result<String> {
        self.call(
            "streams_connect",
            json!({
                "app": app,
                "transport": spec.transport.to_string(),
                "uri": spec.uri,
                "address": spec.address,
                "port": spec.port,
                "tls": spec.tls.as_ref().map(tls_client_to_value),
                "policy": spec.policy.as_ref().map(outbound_policy_to_value),
                "max_frame": spec.max_frame,
                "idle_timeout_seconds": spec.idle_timeout_seconds,
            }),
        )
        .await
    }

    async fn streams_listen(&self, app: &str, spec: &StreamListenerSpec) -> Result<String> {
        self.call(
            "streams_listen",
            json!({
                "app": app,
                "transport": spec.transport.to_string(),
                "address": spec.address,
                "port": spec.port,
                "tls": spec.tls.as_ref().map(tls_server_to_value),
                "auth": spec.auth.as_ref().map(route_auth_to_value),
                "max_frame": spec.max_frame,
                "idle_timeout_seconds": spec.idle_timeout_seconds,
            }),
        )
        .await
    }

    async fn streams_send(&self, app: &str, stream_id: &str, bytes: &[u8]) -> Result<()> {
        self.call(
            "streams_send",
            json!({ "app": app, "stream_id": stream_id, "bytes": bytes }),
        )
        .await
    }

    async fn streams_close(&self, app: &str, stream_id: &str) -> Result<()> {
        self.call(
            "streams_close",
            json!({ "app": app, "stream_id": stream_id }),
        )
        .await
    }

    async fn udp_connect(&self, app: &str, spec: &UdpSpec) -> Result<String> {
        self.call(
            "udp_connect",
            json!({
                "app": app,
                "address": spec.address,
                "port": spec.port,
                "local_address": spec.local_address,
                "local_port": spec.local_port,
                "broadcast": spec.broadcast,
                "ttl": spec.ttl,
            }),
        )
        .await
    }

    async fn udp_listen(&self, app: &str, spec: &UdpListenerSpec) -> Result<String> {
        self.call(
            "udp_listen",
            json!({
                "app": app,
                "address": spec.address,
                "port": spec.port,
                "broadcast": spec.broadcast,
                "max_datagram": spec.max_datagram,
            }),
        )
        .await
    }

    async fn udp_send(
        &self,
        app: &str,
        stream_id: &str,
        datagram: &[u8],
        peer: Option<&str>,
    ) -> Result<()> {
        self.call(
            "udp_send",
            json!({ "app": app, "stream_id": stream_id, "datagram": datagram, "peer": peer }),
        )
        .await
    }

    async fn udp_close(&self, app: &str, stream_id: &str) -> Result<()> {
        self.call("udp_close", json!({ "app": app, "stream_id": stream_id }))
            .await
    }

    async fn raw_open(&self, app: &str, spec: &RawSpec) -> Result<String> {
        self.call(
            "raw_open",
            json!({
                "app": app,
                "transport": spec.transport.to_string(),
                "address": spec.address,
                "port": spec.port,
                "ip_protocol": spec.ip_protocol,
            }),
        )
        .await
    }

    async fn raw_send(
        &self,
        app: &str,
        stream_id: &str,
        packet: &[u8],
        destination: Option<&str>,
    ) -> Result<()> {
        self.call(
            "raw_send",
            json!({ "app": app, "stream_id": stream_id, "packet": packet, "destination": destination }),
        )
        .await
    }

    async fn raw_close(&self, app: &str, stream_id: &str) -> Result<()> {
        self.call("raw_close", json!({ "app": app, "stream_id": stream_id }))
            .await
    }

    async fn dns_serve(&self, app: &str, zone: &DnsZone) -> Result<String> {
        self.call(
            "dns_serve",
            json!({
                "app": app,
                "origin": zone.origin,
                "address": zone.address,
                "port": zone.port,
                "records": zone.records.iter().map(dns_record_to_value).collect::<Vec<_>>(),
                "soa": zone.soa.as_ref().map(dns_soa_to_value),
            }),
        )
        .await
    }

    async fn dns_update(&self, app: &str, listener_id: &str, zone: &DnsZone) -> Result<()> {
        self.call(
            "dns_update",
            json!({
                "app": app,
                "listener_id": listener_id,
                "origin": zone.origin,
                "address": zone.address,
                "port": zone.port,
                "records": zone.records.iter().map(dns_record_to_value).collect::<Vec<_>>(),
                "soa": zone.soa.as_ref().map(dns_soa_to_value),
            }),
        )
        .await
    }

    async fn dns_stop(&self, app: &str, listener_id: &str) -> Result<()> {
        self.call(
            "dns_stop",
            json!({ "app": app, "listener_id": listener_id }),
        )
        .await
    }

    fn set_current_user(&self, user: Option<ferris_auth::User>) {
        *self
            .user
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner) = user.map(|user| UserContext {
            name: user.id,
            email: user.email,
            roles: user.roles,
        });
    }
}
