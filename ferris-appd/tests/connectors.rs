//! Every outbound connector crosses the worker↔host RPC boundary intact.
//!
//! The worker half is the real [`RemoteHostApi`]; the host half is the real
//! `host_rpc::serve` reading JSON frames from a real Unix socket, backed by the
//! real `RealHostApi`. Only the socket owner is a recorder, because the point
//! here is the wire contract: method names, DTO fields, enum spellings, byte
//! payloads and error propagation. The transport's own sockets are exercised
//! end-to-end by `ferris-server/tests/plugin_net/rpc_connectors.rs`.

#![allow(unused_crate_dependencies)]

use std::path::PathBuf;
use std::sync::{Arc, Mutex};

use async_trait::async_trait;
use ferris_appd::host_rpc;
use ferris_appd::remote::RemoteHostApi;
use ferris_wasm::{
    ClientAuth, DnsRecord, DnsRecordType, DnsSoa, DnsZone, HostApi, ListenerTransport,
    OutboundPolicy, OutboundStreamSpec, RawSpec, RawTransport, RouteAuth, StreamListenerSpec,
    StreamService, TlsClient, TlsMaterial, TlsServer, TlsVersion, UdpListenerSpec, UdpSpec,
    set_stream_service,
};

/// One call as the host-side `StreamService` saw it.
#[derive(Debug, PartialEq, Eq)]
enum Seen {
    Connect {
        app: String,
        transport: String,
        uri: String,
        address: Option<String>,
        port: Option<u16>,
        tls: Option<String>,
        policy: Option<String>,
        max_frame: Option<u32>,
        idle: Option<u32>,
    },
    Listen {
        app: String,
        transport: String,
        address: Option<String>,
        port: Option<u16>,
        tls: Option<String>,
        auth: Option<String>,
        max_frame: Option<u32>,
        idle: Option<u32>,
    },
    Send {
        app: String,
        stream_id: String,
        bytes: Vec<u8>,
    },
    Close {
        app: String,
        stream_id: String,
    },
    UdpConnect {
        app: String,
        address: String,
        port: Option<u16>,
        local_address: Option<String>,
        local_port: Option<u16>,
        broadcast: bool,
        ttl: Option<u8>,
    },
    UdpListen {
        app: String,
        address: Option<String>,
        port: Option<u16>,
        broadcast: bool,
        max_datagram: Option<u32>,
    },
    UdpSend {
        app: String,
        stream_id: String,
        datagram: Vec<u8>,
        peer: Option<String>,
    },
    UdpClose {
        app: String,
        stream_id: String,
    },
    RawOpen {
        app: String,
        transport: String,
        address: Option<String>,
        port: Option<u16>,
        ip_protocol: Option<u8>,
    },
    RawSend {
        app: String,
        stream_id: String,
        packet: Vec<u8>,
        destination: Option<String>,
    },
    RawClose {
        app: String,
        stream_id: String,
    },
    DnsServe {
        app: String,
        origin: String,
        address: Option<String>,
        port: Option<u16>,
        records: Vec<String>,
        soa: Option<String>,
    },
    DnsUpdate {
        app: String,
        listener_id: String,
        origin: String,
        address: Option<String>,
        port: Option<u16>,
        records: Vec<String>,
        soa: Option<String>,
    },
    DnsStop {
        app: String,
        listener_id: String,
    },
}

fn material(value: &TlsMaterial) -> String {
    match value {
        TlsMaterial::Pem(text) => format!("pem:{text}"),
        TlsMaterial::Secret(name) => format!("secret:{name}"),
    }
}

const fn version(value: TlsVersion) -> &'static str {
    match value {
        TlsVersion::Tls12 => "tls12",
        TlsVersion::Tls13 => "tls13",
    }
}

const fn client_auth(value: ClientAuth) -> &'static str {
    match value {
        ClientAuth::None => "none",
        ClientAuth::Optional => "optional",
        ClientAuth::Required => "required",
    }
}

fn route_auth(value: &RouteAuth) -> String {
    match value {
        RouteAuth::None => "none".to_string(),
        RouteAuth::Session => "session".to_string(),
        RouteAuth::Capability(name) => format!("capability:{name}"),
    }
}

fn tls_client(value: &TlsClient) -> String {
    format!(
        "cert={:?};key={:?};ca={:?};name={:?};alpn={:?};min={};verify={}",
        value.cert.as_ref().map(material),
        value.key.as_ref().map(material),
        value.ca.as_ref().map(material),
        value.server_name,
        value.alpn,
        version(value.min_version),
        value.verify
    )
}

fn tls_server(value: &TlsServer) -> String {
    format!(
        "cert={};key={};ca={:?};client={};sni={:?};alpn={:?};min={}",
        material(&value.cert),
        material(&value.key),
        value.ca.as_ref().map(material),
        client_auth(value.client_auth),
        value.sni,
        value.alpn,
        version(value.min_version)
    )
}

fn record(value: &DnsRecord) -> String {
    format!(
        "{}|{}|{}|{}|{:?}",
        value.name,
        value.record_type.name(),
        value.ttl,
        value.data,
        value.priority
    )
}

fn soa(value: &DnsSoa) -> String {
    format!(
        "{}|{}|{}|{}|{}|{}|{}",
        value.primary_ns,
        value.admin,
        value.serial,
        value.refresh,
        value.retry,
        value.expire,
        value.minimum_ttl
    )
}

fn zone_args(
    value: &DnsZone,
) -> (
    String,
    Option<String>,
    Option<u16>,
    Vec<String>,
    Option<String>,
) {
    (
        value.origin.clone(),
        value.address.clone(),
        value.port,
        value.records.iter().map(record).collect(),
        value.soa.as_ref().map(soa),
    )
}

struct Recorder {
    seen: Arc<Mutex<Vec<Seen>>>,
}

impl Recorder {
    fn push(&self, call: Seen) {
        self.seen
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .push(call);
    }
}

#[async_trait]
impl StreamService for Recorder {
    async fn connect(&self, app: &str, spec: &OutboundStreamSpec) -> anyhow::Result<String> {
        self.push(Seen::Connect {
            app: app.to_string(),
            transport: spec.transport.to_string(),
            uri: spec.uri.clone(),
            address: spec.address.clone(),
            port: spec.port,
            tls: spec.tls.as_ref().map(tls_client),
            policy: spec.policy.as_ref().map(|policy| {
                format!(
                    "{:?}|{}|{:?}|{}",
                    policy.allowed_hosts,
                    policy.allow_private,
                    policy.max_body,
                    policy.unrestricted
                )
            }),
            max_frame: spec.max_frame,
            idle: spec.idle_timeout_seconds,
        });
        if spec.uri.contains("refused.invalid") {
            anyhow::bail!("the peer refused the connection");
        }
        Ok(format!("stream-{app}"))
    }

    async fn listen(&self, app: &str, spec: &StreamListenerSpec) -> anyhow::Result<String> {
        self.push(Seen::Listen {
            app: app.to_string(),
            transport: spec.transport.to_string(),
            address: spec.address.clone(),
            port: spec.port,
            tls: spec.tls.as_ref().map(tls_server),
            auth: spec.auth.as_ref().map(route_auth),
            max_frame: spec.max_frame,
            idle: spec.idle_timeout_seconds,
        });
        Ok(format!("listen-{app}"))
    }

    async fn send(&self, app: &str, stream_id: &str, bytes: &[u8]) -> anyhow::Result<()> {
        self.push(Seen::Send {
            app: app.to_string(),
            stream_id: stream_id.to_string(),
            bytes: bytes.to_vec(),
        });
        Ok(())
    }

    async fn close(&self, app: &str, stream_id: &str) -> anyhow::Result<()> {
        self.push(Seen::Close {
            app: app.to_string(),
            stream_id: stream_id.to_string(),
        });
        Ok(())
    }

    async fn udp_connect(&self, app: &str, spec: &UdpSpec) -> anyhow::Result<String> {
        self.push(Seen::UdpConnect {
            app: app.to_string(),
            address: spec.address.clone(),
            port: spec.port,
            local_address: spec.local_address.clone(),
            local_port: spec.local_port,
            broadcast: spec.broadcast,
            ttl: spec.ttl,
        });
        Ok(format!("udp-{app}"))
    }

    async fn udp_listen(&self, app: &str, spec: &UdpListenerSpec) -> anyhow::Result<String> {
        self.push(Seen::UdpListen {
            app: app.to_string(),
            address: spec.address.clone(),
            port: spec.port,
            broadcast: spec.broadcast,
            max_datagram: spec.max_datagram,
        });
        Ok(format!("udp-listen-{app}"))
    }

    async fn udp_send(
        &self,
        app: &str,
        stream_id: &str,
        datagram: &[u8],
        peer: Option<&str>,
    ) -> anyhow::Result<()> {
        self.push(Seen::UdpSend {
            app: app.to_string(),
            stream_id: stream_id.to_string(),
            datagram: datagram.to_vec(),
            peer: peer.map(str::to_string),
        });
        Ok(())
    }

    async fn udp_close(&self, app: &str, stream_id: &str) -> anyhow::Result<()> {
        self.push(Seen::UdpClose {
            app: app.to_string(),
            stream_id: stream_id.to_string(),
        });
        Ok(())
    }

    async fn raw_open(&self, app: &str, spec: &RawSpec) -> anyhow::Result<String> {
        self.push(Seen::RawOpen {
            app: app.to_string(),
            transport: spec.transport.to_string(),
            address: spec.address.clone(),
            port: spec.port,
            ip_protocol: spec.ip_protocol,
        });
        Ok(format!("raw-{app}"))
    }

    async fn raw_send(
        &self,
        app: &str,
        stream_id: &str,
        packet: &[u8],
        destination: Option<&str>,
    ) -> anyhow::Result<()> {
        self.push(Seen::RawSend {
            app: app.to_string(),
            stream_id: stream_id.to_string(),
            packet: packet.to_vec(),
            destination: destination.map(str::to_string),
        });
        Ok(())
    }

    async fn raw_close(&self, app: &str, stream_id: &str) -> anyhow::Result<()> {
        self.push(Seen::RawClose {
            app: app.to_string(),
            stream_id: stream_id.to_string(),
        });
        Ok(())
    }

    async fn dns_serve(&self, app: &str, zone: &DnsZone) -> anyhow::Result<String> {
        let (origin, address, port, records, soa) = zone_args(zone);
        self.push(Seen::DnsServe {
            app: app.to_string(),
            origin,
            address,
            port,
            records,
            soa,
        });
        Ok(format!("dns-{app}"))
    }

    async fn dns_update(&self, app: &str, listener_id: &str, zone: &DnsZone) -> anyhow::Result<()> {
        let (origin, address, port, records, soa) = zone_args(zone);
        self.push(Seen::DnsUpdate {
            app: app.to_string(),
            listener_id: listener_id.to_string(),
            origin,
            address,
            port,
            records,
            soa,
        });
        Ok(())
    }

    async fn dns_stop(&self, app: &str, listener_id: &str) -> anyhow::Result<()> {
        self.push(Seen::DnsStop {
            app: app.to_string(),
            listener_id: listener_id.to_string(),
        });
        Ok(())
    }
}

/// Start the real host RPC over a real Unix socket and connect the worker side.
static NEXT: std::sync::atomic::AtomicU32 = std::sync::atomic::AtomicU32::new(0);

async fn worker(seen: Arc<Mutex<Vec<Seen>>>) -> RemoteHostApi {
    assert!(
        set_stream_service(Arc::new(Recorder { seen })),
        "this test binary registers the transport once"
    );
    let db = ferris_db::memory_db().await.expect("memory db");
    let api = host_rpc::host_api(db, None).expect("host api");
    let serial = NEXT.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
    let dir =
        std::env::temp_dir().join(format!("ferris-connectors-{}-{serial}", std::process::id()));
    std::fs::create_dir_all(&dir).expect("temp dir");
    let path: PathBuf = dir.join("host.sock");
    let _ = std::fs::remove_file(&path);
    let listener = tokio::net::UnixListener::bind(&path).expect("bind the rpc socket");
    let connect_path = path.clone();
    tokio::spawn(async move {
        if let Ok((stream, _)) = listener.accept().await {
            let _ = host_rpc::serve(stream, api).await;
        }
        let _ = std::fs::remove_file(&path);
        let _ = std::fs::remove_dir(&dir);
    });
    RemoteHostApi::connect(&connect_path)
        .await
        .expect("connect the worker side")
}

/// `tcp://` and `tls://` connect with the exact TLS and egress policy.
#[tokio::test]
#[allow(clippy::too_many_lines)]
async fn every_outbound_connector_crosses_the_rpc_boundary() {
    let seen = Arc::new(Mutex::new(Vec::new()));
    let remote = worker(Arc::clone(&seen)).await;

    let connect = OutboundStreamSpec {
        transport: ListenerTransport::Tls,
        uri: "tls://example.test:8443".to_string(),
        address: Some("example.test".to_string()),
        port: Some(8443),
        tls: Some(TlsClient {
            cert: Some(TlsMaterial::Pem("CERT-PEM".to_string())),
            key: Some(TlsMaterial::Secret("app/tls-key".to_string())),
            ca: Some(TlsMaterial::Pem("CA-PEM".to_string())),
            server_name: Some("example.test".to_string()),
            alpn: vec!["h2".to_string(), "http/1.1".to_string()],
            min_version: TlsVersion::Tls13,
            verify: false,
        }),
        policy: Some(OutboundPolicy {
            allowed_hosts: vec!["example.test".to_string()],
            allow_private: true,
            max_body: Some(4096),
            unrestricted: false,
        }),
        max_frame: Some(1024),
        idle_timeout_seconds: Some(30),
    };
    assert_eq!(
        remote
            .streams_connect("app", &connect)
            .await
            .expect("connect"),
        "stream-app"
    );

    let listen = StreamListenerSpec {
        transport: ListenerTransport::Tls,
        address: Some("127.0.0.1".to_string()),
        port: Some(9443),
        tls: Some(TlsServer {
            cert: TlsMaterial::Pem("SERVER-CERT".to_string()),
            key: TlsMaterial::Secret("app/server-key".to_string()),
            ca: Some(TlsMaterial::Pem("CLIENT-CA".to_string())),
            client_auth: ClientAuth::Required,
            sni: vec!["api.example.test".to_string()],
            alpn: vec!["h2".to_string()],
            min_version: TlsVersion::Tls12,
        }),
        auth: Some(RouteAuth::Capability("net.admin".to_string())),
        max_frame: Some(2048),
        idle_timeout_seconds: Some(45),
    };
    assert_eq!(
        remote.streams_listen("app", &listen).await.expect("listen"),
        "listen-app"
    );
    remote
        .streams_send("app", "stream-app", b"rpc bytes")
        .await
        .expect("send");
    remote
        .streams_close("app", "stream-app")
        .await
        .expect("close");

    let udp = UdpSpec {
        address: "127.0.0.1".to_string(),
        port: Some(5353),
        local_address: Some("127.0.0.1".to_string()),
        local_port: Some(0),
        broadcast: true,
        ttl: Some(64),
    };
    assert_eq!(
        remote.udp_connect("app", &udp).await.expect("udp connect"),
        "udp-app"
    );
    assert_eq!(
        remote
            .udp_listen(
                "app",
                &UdpListenerSpec {
                    address: Some("0.0.0.0".to_string()),
                    port: Some(5354),
                    broadcast: false,
                    max_datagram: Some(1200),
                }
            )
            .await
            .expect("udp listen"),
        "udp-listen-app"
    );
    remote
        .udp_send("app", "udp-app", b"datagram", Some("127.0.0.1:5353"))
        .await
        .expect("udp send");
    remote.udp_close("app", "udp-app").await.expect("udp close");

    assert_eq!(
        remote
            .raw_open(
                "app",
                &RawSpec {
                    transport: RawTransport::Icmp,
                    address: Some("127.0.0.1".to_string()),
                    port: None,
                    ip_protocol: Some(1),
                }
            )
            .await
            .expect("raw open"),
        "raw-app"
    );
    remote
        .raw_send("app", "raw-app", b"\x08\x00", Some("127.0.0.1"))
        .await
        .expect("raw send");
    remote.raw_close("app", "raw-app").await.expect("raw close");

    let zone = DnsZone {
        origin: "example.test.".to_string(),
        address: Some("127.0.0.1".to_string()),
        port: Some(0),
        records: vec![
            DnsRecord {
                name: "@".to_string(),
                record_type: DnsRecordType::A,
                ttl: 60,
                data: "192.0.2.10".to_string(),
                priority: None,
            },
            DnsRecord {
                name: "mail".to_string(),
                record_type: DnsRecordType::Mx,
                ttl: 120,
                data: "mail.example.test.".to_string(),
                priority: Some(10),
            },
        ],
        soa: Some(DnsSoa {
            primary_ns: "ns1.example.test.".to_string(),
            admin: "hostmaster.example.test.".to_string(),
            serial: 7,
            refresh: 3600,
            retry: 600,
            expire: 86400,
            minimum_ttl: 300,
        }),
    };
    assert_eq!(
        remote.dns_serve("app", &zone).await.expect("dns serve"),
        "dns-app"
    );
    let mut updated = zone.clone();
    updated
        .soa
        .as_mut()
        .expect("the test zone has a soa")
        .serial = 8;
    updated.records[0].data = "192.0.2.11".to_string();
    remote
        .dns_update("app", "dns-app", &updated)
        .await
        .expect("dns update");
    remote.dns_stop("app", "dns-app").await.expect("dns stop");

    let failed = OutboundStreamSpec {
        transport: ListenerTransport::Tcp,
        uri: "tcp://refused.invalid:1".to_string(),
        address: None,
        port: None,
        tls: None,
        policy: None,
        max_frame: None,
        idle_timeout_seconds: None,
    };
    let error = remote
        .streams_connect("app", &failed)
        .await
        .expect_err("the refusal must cross the RPC unchanged");
    assert!(
        error
            .to_string()
            .contains("the peer refused the connection"),
        "the host error text must survive the frame: {error}"
    );

    let seen = seen
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner);
    assert_eq!(
        *seen,
        vec![
            Seen::Connect {
                app: "app".to_string(),
                transport: "tls".to_string(),
                uri: "tls://example.test:8443".to_string(),
                address: Some("example.test".to_string()),
                port: Some(8443),
                tls: Some(
                    "cert=Some(\"pem:CERT-PEM\");key=Some(\"secret:app/tls-key\");\
                     ca=Some(\"pem:CA-PEM\");name=Some(\"example.test\");\
                     alpn=[\"h2\", \"http/1.1\"];min=tls13;verify=false"
                        .to_string()
                ),
                policy: Some("[\"example.test\"]|true|Some(4096)|false".to_string()),
                max_frame: Some(1024),
                idle: Some(30),
            },
            Seen::Listen {
                app: "app".to_string(),
                transport: "tls".to_string(),
                address: Some("127.0.0.1".to_string()),
                port: Some(9443),
                tls: Some(
                    "cert=pem:SERVER-CERT;key=secret:app/server-key;ca=Some(\"pem:CLIENT-CA\");\
                     client=required;sni=[\"api.example.test\"];alpn=[\"h2\"];min=tls12"
                        .to_string()
                ),
                auth: Some("capability:net.admin".to_string()),
                max_frame: Some(2048),
                idle: Some(45),
            },
            Seen::Send {
                app: "app".to_string(),
                stream_id: "stream-app".to_string(),
                bytes: b"rpc bytes".to_vec(),
            },
            Seen::Close {
                app: "app".to_string(),
                stream_id: "stream-app".to_string(),
            },
            Seen::UdpConnect {
                app: "app".to_string(),
                address: "127.0.0.1".to_string(),
                port: Some(5353),
                local_address: Some("127.0.0.1".to_string()),
                local_port: Some(0),
                broadcast: true,
                ttl: Some(64),
            },
            Seen::UdpListen {
                app: "app".to_string(),
                address: Some("0.0.0.0".to_string()),
                port: Some(5354),
                broadcast: false,
                max_datagram: Some(1200),
            },
            Seen::UdpSend {
                app: "app".to_string(),
                stream_id: "udp-app".to_string(),
                datagram: b"datagram".to_vec(),
                peer: Some("127.0.0.1:5353".to_string()),
            },
            Seen::UdpClose {
                app: "app".to_string(),
                stream_id: "udp-app".to_string(),
            },
            Seen::RawOpen {
                app: "app".to_string(),
                transport: "icmp".to_string(),
                address: Some("127.0.0.1".to_string()),
                port: None,
                ip_protocol: Some(1),
            },
            Seen::RawSend {
                app: "app".to_string(),
                stream_id: "raw-app".to_string(),
                packet: b"\x08\x00".to_vec(),
                destination: Some("127.0.0.1".to_string()),
            },
            Seen::RawClose {
                app: "app".to_string(),
                stream_id: "raw-app".to_string(),
            },
            Seen::DnsServe {
                app: "app".to_string(),
                origin: "example.test.".to_string(),
                address: Some("127.0.0.1".to_string()),
                port: Some(0),
                records: vec![
                    "@|a|60|192.0.2.10|None".to_string(),
                    "mail|mx|120|mail.example.test.|Some(10)".to_string(),
                ],
                soa: Some(
                    "ns1.example.test.|hostmaster.example.test.|7|3600|600|86400|300".to_string()
                ),
            },
            Seen::DnsUpdate {
                app: "app".to_string(),
                listener_id: "dns-app".to_string(),
                origin: "example.test.".to_string(),
                address: Some("127.0.0.1".to_string()),
                port: Some(0),
                records: vec![
                    "@|a|60|192.0.2.11|None".to_string(),
                    "mail|mx|120|mail.example.test.|Some(10)".to_string(),
                ],
                soa: Some(
                    "ns1.example.test.|hostmaster.example.test.|8|3600|600|86400|300".to_string()
                ),
            },
            Seen::DnsStop {
                app: "app".to_string(),
                listener_id: "dns-app".to_string(),
            },
            Seen::Connect {
                app: "app".to_string(),
                transport: "tcp".to_string(),
                uri: "tcp://refused.invalid:1".to_string(),
                address: None,
                port: None,
                tls: None,
                policy: None,
                max_frame: None,
                idle: None,
            },
        ]
    );
}
