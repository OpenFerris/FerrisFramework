//! The services the framework offers to plugins.

use anyhow::Result;
use async_trait::async_trait;
use ferris_document::AppCommandScope;

use super::error::BridgeError;
use super::types::{
    CertUsage, DnsZone, DocAggregateRow, DocAggregateSpec, DocOp, DocRecord, ExecutionContext,
    JobState, ListDocsQuery, OutboundHttpRequest, OutboundHttpResponse, OutboundStreamSpec,
    ProcessOutput, ProcessSpec, RawSpec, RequestContext, ScheduleInfo, SchemaDoctypeMeta,
    StreamInfo, StreamListenerSpec, UdpListenerSpec, UdpSpec, UserContext,
};

/// The services the framework offers to plugins. This is the host side of the
/// WIT imports; `ferris-api`/`ferris-document`/`ferris-files` implement it.
///
/// Implementations must be cheap: the call already lives inside the shared
/// runtime, so no extra runtime or spawn machinery is needed here.
#[async_trait]
#[allow(unused_variables)] // default bodies answer `unsupported` without using every argument
pub trait HostApi: Send + Sync + 'static {
    // -- docstore -----------------------------------------------------------
    async fn docstore_list(&self, doctype: &str, query: &ListDocsQuery) -> Result<Vec<DocRecord>> {
        Err(BridgeError::unsupported("docstore_list").into())
    }
    /// Advanced list through the framework's own list runner.
    ///
    /// `request` is the JSON body `POST /api/resource/{doctype}/list` accepts
    /// (`ListRequest`), and the answer is that route's serialized response
    /// envelope, so OR groups, `search` and the Desk's filter grammar reach the
    /// guest without a second query implementation. The engine and its
    /// per-row permissions are the same ones `data.list` and the route use.
    async fn docstore_list_json(&self, doctype: &str, request: &str) -> Result<String> {
        Err(BridgeError::unsupported("docstore_list_json").into())
    }
    async fn docstore_get(&self, doctype: &str, name: &str) -> Result<DocRecord> {
        Err(BridgeError::unsupported("docstore_get").into())
    }
    /// Fetch many documents by name in one call. The result follows `names`
    /// order and omits names that do not exist (unlike `docstore_get`).
    async fn docstore_get_many(&self, doctype: &str, names: &[String]) -> Result<Vec<DocRecord>> {
        Err(BridgeError::unsupported("docstore_get_many").into())
    }
    async fn docstore_create(&self, doctype: &str, data: &str) -> Result<DocRecord> {
        Err(BridgeError::unsupported("docstore_create").into())
    }
    /// Create a document with the plugin `doctype-event` forwarder suppressed:
    /// the row is written and stamped normally, but no guest handler re-enters
    /// on it (`write-disposition.silent`). The explicit sibling of
    /// [`docstore_create`](Self::docstore_create).
    async fn docstore_create_no_events(&self, doctype: &str, data: &str) -> Result<DocRecord> {
        Err(BridgeError::unsupported("docstore_create_no_events").into())
    }
    /// Create-or-update by the `name` in `data` (idempotent upsert).
    async fn docstore_upsert(&self, doctype: &str, data: &str) -> Result<DocRecord> {
        Err(BridgeError::unsupported("docstore_upsert").into())
    }
    /// Upsert that suppresses the plugin `doctype-event` forwarder: the row is
    /// written and stamped normally, but no guest handler re-enters on it.
    async fn docstore_write_no_events(&self, doctype: &str, data: &str) -> Result<DocRecord> {
        Err(BridgeError::unsupported("docstore_write_no_events").into())
    }
    async fn docstore_update(&self, doctype: &str, name: &str, data: &str) -> Result<DocRecord> {
        Err(BridgeError::unsupported("docstore_update").into())
    }
    /// Update a document with the plugin `doctype-event` forwarder suppressed
    /// (`write-disposition.silent`).
    async fn docstore_update_no_events(
        &self,
        doctype: &str,
        name: &str,
        data: &str,
    ) -> Result<DocRecord> {
        Err(BridgeError::unsupported("docstore_update_no_events").into())
    }
    async fn docstore_delete(&self, doctype: &str, name: &str) -> Result<()> {
        Err(BridgeError::unsupported("docstore_delete").into())
    }
    /// Delete a document with the plugin `doctype-event` forwarder suppressed
    /// (`write-disposition.silent`); the row is removed and the engine hooks
    /// still run, but the guest does not re-enter on its own deletion.
    async fn docstore_delete_no_events(&self, doctype: &str, name: &str) -> Result<()> {
        Err(BridgeError::unsupported("docstore_delete_no_events").into())
    }
    /// Count the documents matching `query` without materialising the rows.
    async fn docstore_count(&self, doctype: &str, query: &ListDocsQuery) -> Result<u64> {
        Err(BridgeError::unsupported("docstore_count").into())
    }
    /// Group and aggregate the documents matching `query` (bounded scan).
    async fn docstore_aggregate(
        &self,
        doctype: &str,
        query: &ListDocsQuery,
        group_by: &[String],
        aggregates: &[DocAggregateSpec],
    ) -> Result<Vec<DocAggregateRow>> {
        Err(BridgeError::unsupported("docstore_aggregate").into())
    }
    async fn docstore_bulk_create(
        &self,
        doctype: &str,
        records: &[String],
    ) -> Result<Vec<DocRecord>> {
        Err(BridgeError::unsupported("docstore_bulk_create").into())
    }
    /// [`docstore_bulk_create`](Self::docstore_bulk_create) with the plugin
    /// `doctype-event` forwarder suppressed for the whole batch
    /// (`write-disposition.silent`). A create-only `data.apply` uses this when
    /// every op asked for silence.
    async fn docstore_bulk_create_no_events(
        &self,
        doctype: &str,
        records: &[String],
    ) -> Result<Vec<DocRecord>> {
        Err(BridgeError::unsupported("docstore_bulk_create_no_events").into())
    }
    /// Apply a batch of writes (`upsert`/`update`/`delete`) as **one**
    /// transaction, returning the documents written in op order (`delete` ops
    /// contribute none). Any failing op rolls the whole batch back.
    async fn docstore_apply(&self, ops: &[DocOp]) -> Result<Vec<DocRecord>> {
        Err(BridgeError::unsupported("docstore_apply").into())
    }
    /// [`docstore_apply`](Self::docstore_apply) with the caller's idempotency
    /// scope. When `scope` is `Some`, the command ledger row is written in the
    /// same transaction and a replay returns the saved result; `None` is the
    /// plain, non-deduplicated batch.
    async fn docstore_apply_scoped(
        &self,
        ops: &[DocOp],
        scope: Option<&AppCommandScope>,
    ) -> Result<Vec<DocRecord>> {
        Err(BridgeError::unsupported("docstore_apply_scoped").into())
    }
    /// Rename a document's primary key.
    async fn docstore_rename(
        &self,
        doctype: &str,
        name: &str,
        new_name: &str,
    ) -> Result<DocRecord> {
        Err(BridgeError::unsupported("docstore_rename").into())
    }
    /// Move a document through `submit`/`cancel`/`amend`.
    ///
    /// `action` is the WIT spelling (`submit`, `cancel`, `amend`); an unknown
    /// action is a validation error, never a silent no-op.
    async fn docstore_set_docstatus(
        &self,
        doctype: &str,
        name: &str,
        action: &str,
    ) -> Result<DocRecord> {
        Err(BridgeError::unsupported("docstore_set_docstatus").into())
    }
    /// The complete DocType metadata as the JSON `GET /api/doctype/meta` serves.
    async fn docstore_doctype_json(&self, doctype: &str) -> Result<String> {
        Err(BridgeError::unsupported("docstore_doctype_json").into())
    }
    /// The canonical fieldtype vocabulary, sorted.
    async fn field_types(&self) -> Vec<String> {
        Vec::new()
    }

    // -- pubsub -------------------------------------------------------------
    async fn pubsub_publish(&self, channel: &str, event_type: &str, payload: &str) -> Result<()> {
        Err(BridgeError::unsupported("pubsub_publish").into())
    }

    // -- notification -------------------------------------------------------
    async fn notification_send(
        &self,
        to: &str,
        channel: &str,
        title: &str,
        message: &str,
    ) -> Result<()> {
        Err(BridgeError::unsupported("notification_send").into())
    }

    // -- execution context and log ------------------------------------------
    /// The site, caller locale/timezone and request id of the current call.
    ///
    /// A host with no deployment context answers the safe defaults (`default`,
    /// `en`, `UTC`, no request id) rather than failing an informational read.
    async fn execution_context(&self) -> Result<ExecutionContext> {
        Err(BridgeError::unsupported("execution_context").into())
    }

    /// Write one guest log line through the host's `tracing` subscriber,
    /// tagged with the calling `app`.
    ///
    /// The implementation validates the level and message (see
    /// [`crate::host::log`]) and emits exactly one event; it must never
    /// reinterpret the guest's text as a secret-bearing payload.
    async fn log(&self, app: &str, level: &str, message: &str) -> Result<()> {
        Err(BridgeError::unsupported("log").into())
    }

    /// Attach the request-scoped facts of the operation about to run, so
    /// `execution_context` can report the caller's correlation id, locale and
    /// timezone. `None` clears them for a job, a stream or a background call.
    ///
    /// Defaults to a no-op: a host that cannot observe an inbound request keeps
    /// its configured defaults and reports no request id, which is the honest
    /// answer.
    fn set_request_context(&self, context: Option<RequestContext>) {
        let _ = context;
    }

    // -- identity -----------------------------------------------------------
    async fn naming_next(&self, series: &str) -> Result<String> {
        Err(BridgeError::unsupported("naming_next").into())
    }
    async fn session_current(&self) -> Result<UserContext> {
        Err(BridgeError::unsupported("session_current").into())
    }
    /// Ask whether the (ambient) user may perform `action` on `doctype`.
    ///
    /// With `name == None` this is the DocType-wide check (any row). With a
    /// `name` it is the row-level check: the host resolves the row's owner and
    /// evaluates the policy against it, so `is_owner` grants fire.
    async fn session_can(&self, doctype: &str, action: &str, name: Option<&str>) -> Result<bool> {
        Err(BridgeError::unsupported("session_can").into())
    }
    /// Batch form of [`session_can`](Self::session_can): one boolean per check,
    /// in input order.
    async fn session_can_many(
        &self,
        checks: &[(String, String, Option<String>)],
    ) -> Result<Vec<bool>> {
        Err(BridgeError::unsupported("session_can_many").into())
    }

    // -- scheduler ----------------------------------------------------------
    /// Register the calling plugin's cron schedule; returns its id.
    async fn scheduler_schedule(&self, plugin: &str, record: &str) -> Result<String> {
        Err(BridgeError::unsupported("scheduler_schedule").into())
    }
    /// Enqueue a one-shot job and discard its id (`jobs.enqueue`).
    ///
    /// Kept for compatibility; `scheduler_enqueue_id` is the call that reveals
    /// the queue-assigned id so `scheduler_job_status` can observe it.
    async fn scheduler_enqueue(&self, plugin: &str, job_type: &str, payload: &str) -> Result<()> {
        Err(BridgeError::unsupported("scheduler_enqueue").into())
    }
    /// Enqueue a one-shot job and return the queue-assigned id
    /// (`jobs.enqueue-id`).
    ///
    /// A runtime with no queue backend must fail with
    /// [`BridgeError::unsupported`](super::BridgeError): returning an id that
    /// names no job would be a fabricated success.
    async fn scheduler_enqueue_id(
        &self,
        plugin: &str,
        job_type: &str,
        payload: &str,
    ) -> Result<String> {
        Err(BridgeError::unsupported("scheduler_enqueue_id").into())
    }
    /// The state of a job the calling plugin owns (`jobs.status`).
    ///
    /// A job whose type belongs to another app is `permission-denied`; an
    /// unknown id is `not-found`; a bare (unprefixed) type belongs to no app
    /// and is not queryable.
    async fn scheduler_job_status(&self, plugin: &str, job_id: &str) -> Result<JobState> {
        Err(BridgeError::unsupported("scheduler_job_status").into())
    }
    /// Remove one of the calling plugin's schedules.
    async fn scheduler_cancel(&self, plugin: &str, schedule_id: &str) -> Result<()> {
        Err(BridgeError::unsupported("scheduler_cancel").into())
    }
    /// The calling plugin's schedules, as `(id, job_name, cron, enabled)`.
    async fn scheduler_list(&self, plugin: &str) -> Result<Vec<ScheduleInfo>> {
        Err(BridgeError::unsupported("scheduler_list").into())
    }

    // -- streams ------------------------------------------------------------
    async fn streams_info(&self, stream_id: &str) -> Result<StreamInfo> {
        Err(BridgeError::unsupported("streams_info").into())
    }
    /// The stream's carry-over buffer (empty when the guest set none).
    async fn streams_state(&self, stream_id: &str) -> Result<Vec<u8>> {
        Err(BridgeError::unsupported("streams_state").into())
    }
    /// Replace the stream's carry-over buffer.
    async fn streams_set_state(&self, stream_id: &str, pending: &[u8]) -> Result<()> {
        Err(BridgeError::unsupported("streams_set_state").into())
    }
    /// Push `bytes` to the peer of a live stream (`streams.send`).
    ///
    /// Defaults to [`BridgeError::Unimplemented`]: writing to a live socket is
    /// the transport's job, and the runtime has no transport of its own.
    /// `app` scopes the write: a plugin may only write to a stream it owns.
    async fn streams_send(&self, app: &str, stream_id: &str, bytes: &[u8]) -> Result<()> {
        let _ = (app, stream_id, bytes);
        Err(BridgeError::unimplemented(
            "streams.send (no stream transport in this runtime)",
        ))
    }
    /// Close a live stream or stop accepting on a listener
    /// (`streams.close`). Defaults to [`BridgeError::Unimplemented`] for the
    /// same reason as [`streams_send`](Self::streams_send).
    async fn streams_close(&self, app: &str, stream_id: &str) -> Result<()> {
        let _ = (app, stream_id);
        Err(BridgeError::unimplemented(
            "streams.close (no stream transport in this runtime)",
        ))
    }

    /// Open an outbound stream for `app` (`streams.connect`) and return its
    /// host-assigned id.
    ///
    /// The sockets live in the running server, so the default refuses with
    /// [`BridgeError::Unimplemented`] rather than pretending a connection
    /// exists; a host with a transport overrides it.
    ///
    /// # Errors
    ///
    /// [`BridgeError::Unimplemented`] when this runtime owns no sockets, or the
    /// transport's own failure.
    async fn streams_connect(&self, app: &str, spec: &OutboundStreamSpec) -> Result<String> {
        let _ = (app, spec);
        Err(BridgeError::unimplemented(
            "streams.connect (no stream transport in this runtime)",
        ))
    }

    /// Bind a listener for `app` (`streams.listen`) and return its id.
    ///
    /// Defaults to [`BridgeError::Unimplemented`], like
    /// [`streams_connect`](Self::streams_connect).
    ///
    /// # Errors
    ///
    /// [`BridgeError::Unimplemented`] when this runtime owns no listener, or the
    /// transport's own failure.
    async fn streams_listen(&self, app: &str, spec: &StreamListenerSpec) -> Result<String> {
        let _ = (app, spec);
        Err(BridgeError::unimplemented(
            "streams.listen (no stream transport in this runtime)",
        ))
    }

    // -- datagram sockets ---------------------------------------------------
    //
    // The host owns every datagram socket exactly as it owns every byte
    // stream: the guest names the peer or the bind policy and receives whole
    // datagrams in `handle-datagram`. Opening, writing and closing one is the
    // running server's job, so the defaults refuse with the typed
    // `unsupported` failure instead of pretending a socket exists; a host with
    // a datagram transport overrides them. `app` scopes every operation to the
    // calling plugin, so one app can never write to another app's socket.

    /// Open a connected UDP socket for `app` (`datagrams.udp-connect`) and return its
    /// host-assigned `stream-id`.
    async fn udp_connect(&self, app: &str, spec: &UdpSpec) -> Result<String> {
        let _ = (app, spec);
        Err(BridgeError::unsupported(
            "datagrams.udp-connect (no datagram transport in this runtime)",
        ))
    }

    /// Bind a UDP listener for `app` (`datagrams.udp-listen`) and return its id.
    async fn udp_listen(&self, app: &str, spec: &UdpListenerSpec) -> Result<String> {
        let _ = (app, spec);
        Err(BridgeError::unsupported(
            "datagrams.udp-listen (no datagram transport in this runtime)",
        ))
    }

    /// Send one datagram on a socket or listener (`datagrams.udp-send`); `peer`
    /// overrides the destination for a connected socket and is required for a
    /// listener.
    async fn udp_send(
        &self,
        app: &str,
        stream_id: &str,
        datagram: &[u8],
        peer: Option<&str>,
    ) -> Result<()> {
        let _ = (app, stream_id, datagram, peer);
        Err(BridgeError::unsupported(
            "datagrams.udp-send (no datagram transport in this runtime)",
        ))
    }

    /// Close a UDP socket or stop accepting on a UDP listener. Idempotent by
    /// contract: an unknown id is a no-op.
    async fn udp_close(&self, app: &str, stream_id: &str) -> Result<()> {
        let _ = (app, stream_id);
        Err(BridgeError::unsupported(
            "datagrams.udp-close (no datagram transport in this runtime)",
        ))
    }

    /// Open a raw/ICMP socket for `app` (`datagrams.raw-open`) and return its id.
    async fn raw_open(&self, app: &str, spec: &RawSpec) -> Result<String> {
        let _ = (app, spec);
        Err(BridgeError::unsupported(
            "datagrams.raw-open (no raw-socket transport in this runtime)",
        ))
    }

    /// Send one guest-built packet (`datagrams.raw-send`); `destination` overrides
    /// the peer the packet goes to.
    async fn raw_send(
        &self,
        app: &str,
        stream_id: &str,
        packet: &[u8],
        destination: Option<&str>,
    ) -> Result<()> {
        let _ = (app, stream_id, packet, destination);
        Err(BridgeError::unsupported(
            "datagrams.raw-send (no raw-socket transport in this runtime)",
        ))
    }

    /// Close a raw socket. Idempotent by contract.
    async fn raw_close(&self, app: &str, stream_id: &str) -> Result<()> {
        let _ = (app, stream_id);
        Err(BridgeError::unsupported(
            "datagrams.raw-close (no raw-socket transport in this runtime)",
        ))
    }

    /// Serve `zone` authoritatively (`dns.serve`) and return the listener
    /// id. The host binds UDP and TCP on the same port.
    async fn dns_serve(&self, app: &str, zone: &DnsZone) -> Result<String> {
        let _ = (app, zone);
        Err(BridgeError::unsupported(
            "dns.serve (no DNS transport in this runtime)",
        ))
    }

    /// Replace the records of a live DNS listener atomically (`dns.update`).
    async fn dns_update(&self, app: &str, listener_id: &str, zone: &DnsZone) -> Result<()> {
        let _ = (app, listener_id, zone);
        Err(BridgeError::unsupported(
            "dns.update (no DNS transport in this runtime)",
        ))
    }

    /// Stop answering for a DNS listener. Idempotent by contract.
    async fn dns_stop(&self, app: &str, listener_id: &str) -> Result<()> {
        let _ = (app, listener_id);
        Err(BridgeError::unsupported(
            "dns.stop (no DNS transport in this runtime)",
        ))
    }

    // -- host programs ------------------------------------------------------
    //
    // The program itself runs as a child of the host inside the app's world:
    // the runtime has no fork, no pipe and no deadline of its own, so the
    // defaults refuse with `unsupported` and the server (which owns the
    // process supervisor) overrides them. A host that never wires them keeps
    // answering the truth; `platform.features` reports `process` only when it
    // can.

    /// Run `spec` to completion and return its captured output.
    async fn process_run(&self, app: &str, spec: &ProcessSpec) -> Result<ProcessOutput> {
        let _ = (app, spec);
        Err(BridgeError::unsupported(
            "process.run (no process supervisor in this runtime)",
        ))
    }

    /// Start `spec` without waiting and return its id.
    async fn process_spawn(&self, app: &str, spec: &ProcessSpec) -> Result<String> {
        let _ = (app, spec);
        Err(BridgeError::unsupported(
            "process.spawn (no process supervisor in this runtime)",
        ))
    }

    /// Wait for a spawned process, handing its output over once.
    async fn process_wait(&self, app: &str, process_id: &str) -> Result<ProcessOutput> {
        let _ = (app, process_id);
        Err(BridgeError::unsupported(
            "process.wait (no process supervisor in this runtime)",
        ))
    }

    /// Stop a spawned process and the children the host attributes to it.
    async fn process_kill(&self, app: &str, process_id: &str) -> Result<()> {
        let _ = (app, process_id);
        Err(BridgeError::unsupported(
            "process.kill (no process supervisor in this runtime)",
        ))
    }

    // -- outbound http ------------------------------------------------------
    /// Perform an outbound HTTP call, subject to the host's allow-list, size
    /// caps, timeout and header hygiene.
    async fn http_request(&self, request: &OutboundHttpRequest) -> Result<OutboundHttpResponse> {
        Err(BridgeError::unsupported("http_request").into())
    }

    // -- config -------------------------------------------------------------
    /// Read `key` from the calling plugin's namespace.
    async fn config_get(&self, plugin: &str, key: &str) -> Result<Option<String>> {
        Err(BridgeError::unsupported("config_get").into())
    }
    async fn config_set(&self, plugin: &str, key: &str, value: &str) -> Result<()> {
        Err(BridgeError::unsupported("config_set").into())
    }
    /// Keys of the calling plugin's namespace.
    async fn config_list(&self, plugin: &str) -> Result<Vec<String>> {
        Err(BridgeError::unsupported("config_list").into())
    }
    async fn config_delete(&self, plugin: &str, key: &str) -> Result<()> {
        Err(BridgeError::unsupported("config_delete").into())
    }

    // -- cache --------------------------------------------------------------
    //
    // The cache is a process-local, per-app facility, not a durable service:
    // the default rejects, and the runtime's real host forwards to the
    // process-wide store in `host::cache`. Capacity pressure is eviction, so
    // the only failures are validation ones.

    /// Read `key` from `app`'s cache namespace.
    async fn cache_get(&self, app: &str, key: &str) -> Result<Option<String>> {
        let _ = (app, key);
        Err(BridgeError::unimplemented(
            "platform::cache-get (no cache backend in this runtime)",
        ))
    }

    /// Store `value` under `key` in `app`'s cache namespace.
    async fn cache_set(
        &self,
        app: &str,
        key: &str,
        value: &str,
        ttl_seconds: Option<u32>,
    ) -> Result<()> {
        let _ = (app, key, value, ttl_seconds);
        Err(BridgeError::unimplemented(
            "platform::cache-set (no cache backend in this runtime)",
        ))
    }

    /// Remove `key` from `app`'s cache namespace.
    async fn cache_delete(&self, app: &str, key: &str) -> Result<bool> {
        let _ = (app, key);
        Err(BridgeError::unimplemented(
            "platform::cache-delete (no cache backend in this runtime)",
        ))
    }

    /// Drop every entry of `app`'s cache namespace.
    async fn cache_clear(&self, app: &str) -> Result<()> {
        let _ = app;
        Err(BridgeError::unimplemented(
            "platform::cache-clear (no cache backend in this runtime)",
        ))
    }

    // -- schema -------------------------------------------------------------
    async fn schema_get_doctype(&self, doctype: &str) -> Result<SchemaDoctypeMeta> {
        Err(BridgeError::unsupported("schema_get_doctype").into())
    }
    async fn schema_list_doctypes(&self) -> Result<Vec<String>> {
        Err(BridgeError::unsupported("schema_list_doctypes").into())
    }

    // -- pki ----------------------------------------------------------------
    /// Sign a PKCS#10 CSR (DER, base64) with the host's internal CA and return
    /// the issued certificate as PEM. The CA private key stays on the host and
    /// never crosses into the guest. `plugin` is the calling app: the provider
    /// records it as the certificate's issuer-scope.
    async fn pki_sign_csr(
        &self,
        plugin: &str,
        csr_der_b64: &str,
        ttl_seconds: u32,
    ) -> Result<String> {
        Err(BridgeError::unsupported("pki_sign_csr").into())
    }
    /// [`pki_sign_csr`](Self::pki_sign_csr) carrying what the certificate is
    /// for (`platform.sign-csr(usage)`).
    ///
    /// Defaults to the usage-less signature so an existing provider keeps
    /// working; a provider that can distinguish a server certificate overrides
    /// it. `usage = server` additionally requires `tls-server`, which the
    /// bridge checks before calling.
    async fn pki_sign_csr_usage(
        &self,
        plugin: &str,
        csr_der_b64: &str,
        ttl_seconds: u32,
        usage: CertUsage,
    ) -> Result<String> {
        let _ = usage;
        self.pki_sign_csr(plugin, csr_der_b64, ttl_seconds).await
    }
    /// The internal CA certificate in PEM.
    async fn pki_ca_cert(&self) -> Result<String> {
        Err(BridgeError::unsupported("pki_ca_cert").into())
    }
    /// Revoke a certificate by its lowercase hex SHA-256 fingerprint.
    ///
    /// Scoped to the certificates `plugin` issued; another app's fingerprint is
    /// rejected exactly like an unknown one.
    async fn pki_revoke(&self, plugin: &str, fingerprint: &str) -> Result<()> {
        Err(BridgeError::unsupported("pki_revoke").into())
    }
    /// Whether a fingerprint is revoked.
    async fn pki_is_revoked(&self, fingerprint: &str) -> Result<bool> {
        Err(BridgeError::unsupported("pki_is_revoked").into())
    }

    /// Attach the ambient user of the current operation to the host, so
    /// plugin `session` imports and host docstore calls resolve the *real*
    /// caller. Synchronous and infallible by design; the default no-op is the
    /// safe choice for hosts that track no identity (they simply report
    /// anonymous and deny).
    fn set_current_user(&self, user: Option<ferris_auth::User>) {
        let _ = user;
    }

    /// Enter/leave **certificate service mode** for the current operation.
    ///
    /// A verified client certificate authenticates a *device*, not a session:
    /// the operation carries `client-identity` but no user. The engine is
    /// default-deny for an anonymous context, so the plugin's own `docstore`
    /// calls on the request path (`hook::on_read_saved` reads `Equipo`) would be
    /// denied before any `DocPerm` rule is consulted (H7). While this flag is
    /// set the host runs docstore operations under an anonymous-but-allowed
    /// service context — the same `ctx.user = None` + `allow_anonymous` pattern
    /// the framework already uses for its system routes
    /// (`ferris-api/src/store.rs::get_single_system`). The plugin is trusted
    /// code, and the *plugin* remains the authority on what the certificate
    /// means; the host only stops default-denying it. Defaults to a no-op.
    fn set_certificate_service(&self, active: bool) {
        let _ = active;
    }

    /// Register a live stream the host is forwarding to `handle-stream`.
    /// Defaults to a no-op; hosts that want `streams::info` to answer must
    /// keep the registry.
    fn register_stream(&self, stream_id: &str, info: StreamInfo) {
        let _ = (stream_id, info);
    }

    /// Take every live stream of this host instance, leaving it empty.
    ///
    /// Trap recovery calls this on the poisoned instance and
    /// [`Self::restore_stream_state`] on its replacement, so the connections
    /// the transport already accepted keep their `streams::info` metadata, the
    /// mTLS client identity and their carry-over buffer. Defaults to an empty
    /// snapshot for hosts that keep no stream registry.
    fn take_stream_state(&self) -> crate::host::StreamState {
        crate::host::StreamState::default()
    }

    /// Restore a snapshot taken by [`Self::take_stream_state`]. Defaults to a
    /// no-op, like [`Self::register_stream`].
    fn restore_stream_state(&self, state: crate::host::StreamState) {
        let _ = state;
    }

    /// Forget a closed stream.
    fn unregister_stream(&self, stream_id: &str) {
        let _ = stream_id;
    }

    /// Account `bytes` forwarded into `handle-stream` for `stream_id`, so
    /// `streams::info` can report `bytes-received`. Defaults to a no-op.
    fn stream_received(&self, stream_id: &str, bytes: usize) {
        let _ = (stream_id, bytes);
    }

    /// Client-certificate identity of the connection that registered
    /// `stream_id`, when the host terminated mutual TLS for it.
    ///
    /// Synchronous on purpose: the plugin forwarder consults it while the
    /// guest call is in flight, to enable certificate service mode for a
    /// device-authenticated stream with no session (the guest reads the
    /// docstore on `handle-stream`, e.g. to resolve the raw wire against the
    /// `Sensor` rows). Hosts that do not track identities return `None`.
    fn stream_client_identity(&self, stream_id: &str) -> Option<ferris_core::ClientIdentity> {
        let _ = stream_id;
        None
    }
}
