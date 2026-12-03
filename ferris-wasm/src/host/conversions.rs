//! Conversions between the host records and the WIT records.
//!
//! The host keeps its own records on purpose: [`HostApi`](super::HostApi) is
//! free of the generated bindings, so a WIT bump touches this file plus the
//! bridges instead of every service implementation. Every conversion lives
//! here so a new field is a single compile error, not a silently dropped value.

use super::types::{
    CertUsage, DnsRecord, DnsRecordType, DnsSoa, DnsZone, DocAggregateRow, DocAggregateSpec,
    DocFilter, DocOp, DocRecord, ListDocsQuery, ListenerTransport, OutboundHttpRequest,
    OutboundHttpResponse, OutboundPolicy, OutboundStreamSpec, ProcessSpec, RawSpec, RawTransport,
    StreamInfo, StreamListenerSpec, UdpListenerSpec, UdpSpec, UserContext, WriteDisposition,
};
use crate::ferris::framework::types as wit_types;
use crate::ferris::framework::{
    data as wit_data, datagrams as wit_datagrams, dns as wit_dns, http as wit_http, pki as wit_pki,
    platform as wit_platform, process as wit_process, streams as wit_streams,
};

// -- documents --------------------------------------------------------------

impl From<wit_data::Document> for DocRecord {
    fn from(doc: wit_data::Document) -> Self {
        Self {
            name: doc.name,
            doctype: doc.doctype,
            owner: doc.owner,
            docstatus: doc.docstatus,
            data: doc.data,
        }
    }
}

impl From<DocRecord> for wit_data::Document {
    fn from(doc: DocRecord) -> Self {
        Self {
            name: doc.name,
            doctype: doc.doctype,
            owner: doc.owner,
            docstatus: doc.docstatus,
            data: doc.data,
        }
    }
}

// -- queries ----------------------------------------------------------------

/// The `op` vocabulary the host query engine already understands.
const fn filter_op_name(op: wit_data::Op) -> &'static str {
    match op {
        wit_data::Op::Eq => "eq",
        wit_data::Op::Ne => "ne",
        wit_data::Op::Like => "like",
        wit_data::Op::In => "in",
        wit_data::Op::Gt => "gt",
        wit_data::Op::Gte => "gte",
        wit_data::Op::Lt => "lt",
        wit_data::Op::Lte => "lte",
        wit_data::Op::Between => "between",
    }
}

impl From<wit_data::Filter> for DocFilter {
    fn from(filter: wit_data::Filter) -> Self {
        Self {
            field: filter.field,
            op: filter_op_name(filter.op).to_string(),
            value: filter.value,
        }
    }
}

/// A WIT `data.query` as the host's list parameters.
pub(super) fn list_query_from_wit(query: wit_data::Query) -> ListDocsQuery {
    ListDocsQuery {
        filters: query.filters.into_iter().map(DocFilter::from).collect(),
        or_groups: query
            .or_groups
            .unwrap_or_default()
            .into_iter()
            .map(|group| group.into_iter().map(DocFilter::from).collect())
            .collect(),
        search: query.search,
        order_by: query
            .order_by
            .into_iter()
            .map(|sort| {
                (
                    sort.field,
                    if sort.desc { "desc" } else { "asc" }.to_string(),
                )
            })
            .collect(),
        limit: query.limit,
        offset: query.offset,
        fields: query.fields,
    }
}

// -- writes -----------------------------------------------------------------

/// The host-side name of an `op-kind`, which is also the key
/// [`HostApi::docstore_apply`](super::HostApi::docstore_apply) dispatches on.
pub(super) const fn op_kind_name(kind: wit_data::OpKind) -> &'static str {
    match kind {
        wit_data::OpKind::Create => "create",
        wit_data::OpKind::Update => "update",
        wit_data::OpKind::Upsert => "upsert",
        wit_data::OpKind::Delete => "delete",
        wit_data::OpKind::Submit => "submit",
        wit_data::OpKind::Cancel => "cancel",
    }
}

/// One WIT `data.write-op` as the host's apply-op record. `name` flattens the
/// WIT `option<string>`; a `delete` keeps its name and drops its body.
pub(super) fn doc_op_from_wit(write: wit_data::WriteOp) -> DocOp {
    DocOp {
        kind: op_kind_name(write.kind).to_string(),
        doctype: write.doctype,
        name: write.name.unwrap_or_default(),
        reference: write.ref_,
        data: write.data,
        expected_version: write.expected_version,
        disposition: match write.disposition {
            wit_data::WriteDisposition::EmitEvents => WriteDisposition::EmitEvents,
            wit_data::WriteDisposition::Silent => WriteDisposition::Silent,
        },
    }
}

// -- aggregates -------------------------------------------------------------

/// The host-side name of an `aggregate-fn`.
const fn aggregate_fn_name(function: wit_data::AggregateFn) -> &'static str {
    match function {
        wit_data::AggregateFn::Count => "count",
        wit_data::AggregateFn::Sum => "sum",
        wit_data::AggregateFn::Avg => "avg",
        wit_data::AggregateFn::Min => "min",
        wit_data::AggregateFn::Max => "max",
    }
}

impl From<wit_data::AggregateSpec> for DocAggregateSpec {
    fn from(spec: wit_data::AggregateSpec) -> Self {
        Self {
            func: aggregate_fn_name(spec.fn_).to_string(),
            field: spec.field,
            alias: spec.alias,
        }
    }
}

impl From<DocAggregateRow> for wit_data::AggregateRow {
    fn from(row: DocAggregateRow) -> Self {
        Self {
            group: row.group,
            values: row.values,
        }
    }
}

// -- http -------------------------------------------------------------------

impl From<OutboundHttpResponse> for wit_http::Response {
    fn from(response: OutboundHttpResponse) -> Self {
        Self {
            status: response.status,
            headers: response.headers,
            body: response.body,
        }
    }
}

impl OutboundHttpRequest {
    /// Build the host record from the guest's `http.request` **by value**.
    ///
    /// The bridge owns the WIT record (it is the `send` parameter), so method,
    /// URL, headers and body are moved: only `tls` is left for the bridge to
    /// resolve, and it is taken out of the request before this call. The
    /// `From` impl below stays for the older call sites.
    pub(crate) fn from_wit(request: wit_http::Request) -> Self {
        let wit_http::Request {
            method,
            url,
            headers,
            body,
            timeout_ms,
            redirects,
            tls: _,
            policy,
        } = request;
        let policy_timeout = policy.as_ref().and_then(|p| p.timeout_ms);
        let policy_redirects = policy.as_ref().map(|p| p.redirects);
        let allow_private = policy.as_ref().is_some_and(|p| p.allow_private);
        let max_body = policy.as_ref().and_then(|p| p.max_body);
        let allow_credentials = policy.as_ref().is_some_and(|p| p.allow_credentials);
        // Moved out of the policy record, not cloned.
        let allowed_hosts = policy.map_or_else(Vec::new, |p| p.allowed_hosts);
        // `timeout-ms` on the request is clamped by the host ceiling; the
        // policy's value is the fallback when the call names none.
        let redirects = redirects.or(policy_redirects);
        Self {
            method,
            url,
            headers,
            body,
            timeout_ms: timeout_ms.or(policy_timeout),
            redirect_policy: redirects.map(|redirects| redirect_policy_name(redirects).to_string()),
            // A guest policy can only narrow: an empty list means "no
            // narrowing", never "any host".
            allowed_hosts,
            allow_private,
            max_body,
            redirect_hops: redirects.and_then(|redirects| match redirects {
                wit_types::RedirectPolicy::Limited(hops) => Some(hops),
                _ => None,
            }),
            allow_credentials,
            unrestricted: false,
            // Filled in by the bridge, which has the app identity and the
            // config store needed to resolve `tls-material.secret`.
            tls: None,
        }
    }
}

impl From<wit_http::Request> for OutboundHttpRequest {
    fn from(request: wit_http::Request) -> Self {
        Self::from_wit(request)
    }
}

/// The host-side name of a `redirect-policy`.
const fn redirect_policy_name(policy: wit_types::RedirectPolicy) -> &'static str {
    match policy {
        wit_types::RedirectPolicy::None => "none",
        wit_types::RedirectPolicy::Limited(_) => "limited",
        wit_types::RedirectPolicy::Follow => "follow",
    }
}

// -- streams ----------------------------------------------------------------

impl From<wit_types::StreamTransport> for ListenerTransport {
    fn from(transport: wit_types::StreamTransport) -> Self {
        match transport {
            wit_types::StreamTransport::Websocket => Self::Websocket,
            wit_types::StreamTransport::Tcp => Self::Tcp,
            wit_types::StreamTransport::Tls => Self::Tls,
            wit_types::StreamTransport::Udp => Self::Udp,
            wit_types::StreamTransport::Raw => Self::Raw,
            wit_types::StreamTransport::Icmp => Self::Icmp,
        }
    }
}

impl From<wit_types::StreamListen> for StreamListenerSpec {
    fn from(spec: wit_types::StreamListen) -> Self {
        Self {
            transport: spec.transport.into(),
            address: spec.address,
            port: spec.port,
            tls: spec.tls,
            auth: spec.auth,
            max_frame: spec.max_frame,
            idle_timeout_seconds: spec.idle_timeout_seconds,
        }
    }
}

/// The outbound policy of one call: the intersection of what the guest asked
/// and what the operator granted. `unrestricted` comes from the bridge (the
/// `http-unrestricted` grant), never from the guest.
impl From<&wit_types::HttpPolicy> for OutboundPolicy {
    fn from(policy: &wit_types::HttpPolicy) -> Self {
        Self {
            allowed_hosts: policy.allowed_hosts.clone(),
            allow_private: policy.allow_private,
            max_body: policy.max_body,
            unrestricted: false,
        }
    }
}

/// `streams.connect-spec` as the transport's outbound record.
pub(super) fn connect_spec_from_wit(spec: wit_streams::ConnectSpec) -> OutboundStreamSpec {
    OutboundStreamSpec {
        transport: spec.transport.into(),
        uri: spec.uri,
        address: spec.address,
        port: spec.port,
        tls: spec.tls,
        policy: spec.policy.as_ref().map(OutboundPolicy::from),
        max_frame: spec.max_frame,
        idle_timeout_seconds: spec.idle_timeout_seconds,
    }
}

/// A live stream as `streams.describe` reports it.
impl From<StreamInfo> for wit_streams::StreamInfo {
    fn from(info: StreamInfo) -> Self {
        Self {
            transport: info.transport,
            peer: info.peer,
            auth_required: info.auth_required,
            created_at: info.created_at,
            bytes_received: info.bytes_received,
            client_identity: info.client_identity.map(super::types::wit_client_identity),
            registration_id: info.registration_id,
            listener: info.listener,
            protocol: info.protocol,
            local_addr: info.local_addr,
            remote_addr: info.remote_addr,
            port: info.port,
        }
    }
}

impl StreamInfo {
    /// Consume into the WIT `streams.stream-info` the guest receives.
    pub(super) fn into_wit(self) -> wit_streams::StreamInfo {
        self.into()
    }
}

// -- datagram sockets -------------------------------------------------------

impl From<wit_datagrams::UdpSpec> for UdpSpec {
    fn from(spec: wit_datagrams::UdpSpec) -> Self {
        Self {
            address: spec.address,
            port: spec.port,
            local_address: spec.local_address,
            local_port: spec.local_port,
            broadcast: spec.broadcast,
            ttl: spec.ttl,
        }
    }
}

impl From<wit_datagrams::UdpListener> for UdpListenerSpec {
    fn from(spec: wit_datagrams::UdpListener) -> Self {
        Self {
            address: spec.address,
            port: spec.port,
            broadcast: spec.broadcast,
            max_datagram: spec.max_datagram,
        }
    }
}

/// `datagrams.raw-spec` as the transport's record.
///
/// The wire enum is the shared `stream-transport`, but a raw socket can only
/// be `raw` or `icmp`: any other case is `validation-failed` here rather than a
/// transport silently opening a different kind of socket.
pub(super) fn raw_spec_from_wit(spec: wit_datagrams::RawSpec) -> Result<RawSpec, wit_types::Error> {
    let transport = match spec.transport {
        wit_types::StreamTransport::Raw => RawTransport::Raw,
        wit_types::StreamTransport::Icmp => RawTransport::Icmp,
        other => {
            return Err(wit_types::Error::ValidationFailed(format!(
                "datagrams.raw-open accepts `raw` or `icmp`, not {other:?}"
            )));
        }
    };
    Ok(RawSpec {
        transport,
        address: spec.address,
        port: spec.port,
        ip_protocol: spec.ip_protocol,
    })
}

// -- authoritative DNS ------------------------------------------------------

/// The host-side name of a `dns-record-type`.
const fn dns_record_type(record_type: wit_dns::RecordType) -> DnsRecordType {
    match record_type {
        wit_dns::RecordType::A => DnsRecordType::A,
        wit_dns::RecordType::Aaaa => DnsRecordType::Aaaa,
        wit_dns::RecordType::Cname => DnsRecordType::Cname,
        wit_dns::RecordType::Mx => DnsRecordType::Mx,
        wit_dns::RecordType::Txt => DnsRecordType::Txt,
        wit_dns::RecordType::Srv => DnsRecordType::Srv,
        wit_dns::RecordType::Ptr => DnsRecordType::Ptr,
        wit_dns::RecordType::Ns => DnsRecordType::Ns,
        wit_dns::RecordType::Soa => DnsRecordType::Soa,
    }
}

impl From<wit_dns::Record> for DnsRecord {
    fn from(record: wit_dns::Record) -> Self {
        Self {
            name: record.name,
            record_type: dns_record_type(record.type_),
            ttl: record.ttl,
            data: record.data,
            priority: record.priority,
        }
    }
}

impl From<wit_dns::Soa> for DnsSoa {
    fn from(soa: wit_dns::Soa) -> Self {
        Self {
            primary_ns: soa.primary_ns,
            admin: soa.admin,
            serial: soa.serial,
            refresh: soa.refresh,
            retry: soa.retry,
            expire: soa.expire,
            minimum_ttl: soa.minimum_ttl,
        }
    }
}

impl From<wit_dns::Zone> for DnsZone {
    fn from(zone: wit_dns::Zone) -> Self {
        Self {
            origin: zone.origin,
            address: zone.address,
            port: zone.port,
            records: zone.records.into_iter().map(DnsRecord::from).collect(),
            soa: zone.soa.map(DnsSoa::from),
        }
    }
}

// -- host programs ----------------------------------------------------------

impl From<wit_process::ProcessSpec> for ProcessSpec {
    fn from(spec: wit_process::ProcessSpec) -> Self {
        Self {
            program: spec.program,
            args: spec.args,
            env: spec.env,
            cwd: spec.cwd,
            stdin: spec.stdin,
            timeout_ms: spec.timeout_ms,
        }
    }
}

impl From<super::types::ProcessOutput> for wit_process::ProcessOutput {
    fn from(output: super::types::ProcessOutput) -> Self {
        Self {
            status: output.status,
            stdout: output.stdout,
            stderr: output.stderr,
            timed_out: output.timed_out,
        }
    }
}

// -- identity and PKI -------------------------------------------------------

impl From<UserContext> for wit_platform::User {
    fn from(user: UserContext) -> Self {
        Self {
            name: user.name,
            email: user.email,
            roles: user.roles,
        }
    }
}

/// What a signed certificate is for.
pub(super) const fn cert_usage_from_wit(usage: wit_pki::CertUsage) -> CertUsage {
    match usage {
        wit_pki::CertUsage::Client => CertUsage::Client,
        wit_pki::CertUsage::Server => CertUsage::Server,
    }
}

// -- bridge shorthands ------------------------------------------------------
//
// The bridges read as a pipeline (`query.from_wit()`, `doc.into_wit()`) instead
// of importing a `From` impl per record. The conversion itself stays in this
// module, so a WIT field change is still one compile error here.

impl DocRecord {
    /// Consume into the WIT document the guest receives.
    pub(super) fn into_wit(self) -> wit_data::Document {
        self.into()
    }
}

impl ListDocsQuery {
    /// A WIT `data.query` as the host's list parameters.
    pub(super) fn from_wit(query: wit_data::Query) -> Self {
        list_query_from_wit(query)
    }
}

impl DocAggregateSpec {
    /// A WIT `data.aggregate-spec` as the host's spec record.
    pub(super) fn from_wit(spec: wit_data::AggregateSpec) -> Self {
        spec.into()
    }
}

impl DocOp {
    /// A WIT `data.write-op` as the host's apply-op record.
    pub(super) fn from_wit(write: wit_data::WriteOp) -> Self {
        doc_op_from_wit(write)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn filter(field: &str, op: wit_data::Op) -> wit_data::Filter {
        wit_data::Filter {
            field: field.to_string(),
            op,
            value: "v".to_string(),
        }
    }

    /// The host query engine speaks the kebab-case names, and a `sort` record
    /// (`desc: bool`) becomes the ("field", "asc"|"desc") pair it expects.
    #[test]
    fn a_wit_query_maps_onto_the_host_list_parameters() {
        let query = wit_data::Query {
            filters: vec![
                filter("status", wit_data::Op::Eq),
                filter("n", wit_data::Op::Gte),
            ],
            or_groups: Some(vec![
                vec![filter("region", wit_data::Op::Eq)],
                vec![filter("tag", wit_data::Op::Like)],
            ]),
            search: Some("alpha".into()),
            order_by: vec![
                wit_data::Sort {
                    field: "creation".into(),
                    desc: true,
                },
                wit_data::Sort {
                    field: "name".into(),
                    desc: false,
                },
            ],
            limit: Some(10),
            offset: Some(20),
            fields: Some(vec!["name".into()]),
        };
        let mapped = list_query_from_wit(query);
        assert_eq!(
            mapped
                .filters
                .iter()
                .map(|f| (f.field.as_str(), f.op.as_str()))
                .collect::<Vec<_>>(),
            vec![("status", "eq"), ("n", "gte")]
        );
        assert_eq!(
            mapped.order_by,
            vec![
                ("creation".to_string(), "desc".to_string()),
                ("name".to_string(), "asc".to_string()),
            ]
        );
        assert_eq!(mapped.limit, Some(10));
        assert_eq!(mapped.offset, Some(20));
        assert_eq!(mapped.fields, Some(vec!["name".to_string()]));
        assert_eq!(mapped.search.as_deref(), Some("alpha"));
        assert_eq!(
            mapped
                .or_groups
                .iter()
                .map(|group| {
                    group
                        .iter()
                        .map(|f| (f.field.as_str(), f.op.as_str()))
                        .collect::<Vec<_>>()
                })
                .collect::<Vec<_>>(),
            vec![vec![("region", "eq")], vec![("tag", "like")]]
        );
    }

    /// `write-op` flattens `name` and carries the disposition the engine needs
    /// to decide whether the app's handlers re-enter.
    #[test]
    fn a_wit_write_maps_kind_name_and_disposition() {
        let op = DocOp::from_wit(wit_data::WriteOp {
            kind: wit_data::OpKind::Upsert,
            doctype: "Task".into(),
            name: None,
            ref_: Some("task".into()),
            data: Some("{\"name\":\"T-1\"}".into()),
            expected_version: None,
            disposition: wit_data::WriteDisposition::Silent,
        });
        assert_eq!(op.kind, "upsert");
        assert_eq!(op.name, "");
        assert_eq!(op.reference.as_deref(), Some("task"));
        assert_eq!(op.disposition, WriteDisposition::Silent);

        let delete = DocOp::from_wit(wit_data::WriteOp {
            kind: wit_data::OpKind::Delete,
            doctype: "Task".into(),
            name: Some("T-1".into()),
            ref_: None,
            data: None,
            expected_version: None,
            disposition: wit_data::WriteDisposition::EmitEvents,
        });
        assert_eq!(delete.kind, "delete");
        assert_eq!(delete.name, "T-1");
        assert_eq!(delete.reference, None);
        assert_eq!(delete.disposition, WriteDisposition::EmitEvents);
    }

    /// The bridge takes the WIT request by value: the body and headers are
    /// moved into the host record (no clone of a possibly large body), and the
    /// TLS record is left for the bridge to resolve.
    #[test]
    fn an_outbound_request_takes_the_guest_body_and_headers_by_value() {
        let body = vec![7_u8; 1024 * 1024];
        let request = wit_http::Request {
            method: "POST".into(),
            url: "https://example.test/upload".into(),
            headers: vec![("content-type".into(), "application/octet-stream".into())],
            body: Some(body.clone()),
            timeout_ms: Some(2500),
            redirects: None,
            tls: None,
            policy: Some(wit_types::HttpPolicy {
                allowed_hosts: vec!["example.test".into()],
                allow_private: true,
                max_body: Some(2 * 1024 * 1024),
                timeout_ms: Some(9000),
                redirects: wit_types::RedirectPolicy::Limited(3),
                allow_credentials: false,
            }),
        };
        let outbound = OutboundHttpRequest::from_wit(request);
        assert_eq!(outbound.method, "POST");
        assert_eq!(outbound.url, "https://example.test/upload");
        assert_eq!(
            outbound.headers,
            vec![(
                "content-type".to_string(),
                "application/octet-stream".to_string()
            )]
        );
        assert_eq!(outbound.body.as_deref(), Some(body.as_slice()));
        // The request's timeout wins over the policy's.
        assert_eq!(outbound.timeout_ms, Some(2500));
        assert_eq!(outbound.allowed_hosts, vec!["example.test".to_string()]);
        assert!(outbound.allow_private);
        assert_eq!(outbound.max_body, Some(2 * 1024 * 1024));
        assert_eq!(outbound.redirect_policy.as_deref(), Some("limited"));
        assert_eq!(outbound.redirect_hops, Some(3));
        assert!(!outbound.allow_credentials);
        assert!(!outbound.unrestricted);
        assert!(
            outbound.tls.is_none(),
            "the bridge resolves the TLS record itself"
        );

        // The record conversion still works for the existing call sites.
        let converted = OutboundHttpRequest::from(wit_http::Request {
            method: "GET".into(),
            url: "https://example.test/".into(),
            headers: Vec::new(),
            body: None,
            timeout_ms: None,
            redirects: None,
            tls: None,
            policy: None,
        });
        assert_eq!(converted.timeout_ms, None);
        assert_eq!(converted.allowed_hosts, Vec::<String>::new());
    }
}
