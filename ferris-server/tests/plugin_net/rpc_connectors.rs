//! Every outbound connector, end to end, through the worker's RPC seam.
//!
//! The chain under test is the real one a process app uses:
//!
//! ```text
//! RemoteHostApi ──JSON/unix──▶ host_rpc::serve ──▶ RealHostApi
//!                                                   └▶ ServerStreams ──▶ OS socket
//! ```
//!
//! The recorder in `ferris-appd/tests/connectors.rs` proves the DTOs; this test
//! proves the sockets. Loopback only, no external network.

use std::path::PathBuf;
use std::sync::Arc;
use std::time::Duration;

use ferris_appd::host_rpc;
use ferris_appd::remote::RemoteHostApi;
use ferris_wasm::{
    DnsRecord, DnsRecordType, DnsSoa, DnsZone, HostApi, ListenerTransport, RawSpec, RawTransport,
    StreamListenerSpec, UdpListenerSpec, UdpSpec, set_stream_service,
};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::{TcpListener, TcpStream, UdpSocket};
use tokio::time::timeout;

use super::support;

const TIMEOUT: Duration = Duration::from_secs(10);
const TYPE_A: u16 = 1;
const CLASS_IN: u16 = 1;

/// The process-wide transport is a `OnceLock`, and these tests share one test
/// binary. The first test registers its store; the rest reuse it, which is fine
/// because every test drives the same `probe` app.
static REGISTERED: std::sync::Once = std::sync::Once::new();
static NEXT: std::sync::atomic::AtomicU32 = std::sync::atomic::AtomicU32::new(0);

async fn worker() -> Option<RemoteHostApi> {
    let streams = support::transport().await?;
    REGISTERED.call_once(|| {
        assert!(set_stream_service(Arc::new(streams)));
    });
    let db = ferris_db::memory_db().await.expect("memory db");
    let api = host_rpc::host_api(db, None).expect("host api");
    let serial = NEXT.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
    let dir = std::env::temp_dir().join(format!(
        "ferris-rpc-connectors-{}-{serial}",
        std::process::id()
    ));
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
    Some(
        RemoteHostApi::connect(&connect_path)
            .await
            .expect("connect the worker side"),
    )
}

/// `streams.connect`/`send`/`close` reach a real TCP peer.
#[tokio::test]
async fn a_tcp_stream_crosses_the_rpc_boundary_and_reaches_its_peer() {
    let Some(worker) = worker().await else {
        return;
    };
    let peer = TcpListener::bind("127.0.0.1:0").await.expect("peer binds");
    let port = peer.local_addr().expect("peer address").port();
    let accept = tokio::spawn(async move {
        let (mut socket, _) = peer.accept().await.expect("peer accepts");
        let mut received = vec![0_u8; 64];
        let size = socket.read(&mut received).await.expect("peer reads");
        received.truncate(size);
        received
    });

    let id = timeout(
        TIMEOUT,
        worker.streams_connect("probe", &support::connect_spec(port, true)),
    )
    .await
    .expect("connect answers before the deadline")
    .expect("the RPC connect reaches the peer");

    timeout(TIMEOUT, worker.streams_send("probe", &id, b"rpc tcp hello"))
        .await
        .expect("send answers before the deadline")
        .expect("the guest writes through the RPC");

    let received = timeout(TIMEOUT, accept)
        .await
        .expect("the peer reads before the deadline")
        .expect("the accept task finished");
    assert_eq!(received, b"rpc tcp hello");

    worker
        .streams_close("probe", &id)
        .await
        .expect("the RPC close reaches the transport");
}

/// `streams.listen` binds a real socket and the app's `handle_stream` echoes.
#[tokio::test]
async fn a_tcp_listener_opened_over_rpc_serves_a_real_client() {
    let Some(worker) = worker().await else {
        return;
    };
    let id = timeout(
        TIMEOUT,
        worker.streams_listen(
            "probe",
            &StreamListenerSpec {
                transport: ListenerTransport::Tcp,
                address: Some("127.0.0.1".to_string()),
                port: Some(0),
                tls: None,
                auth: None,
                max_frame: None,
                idle_timeout_seconds: Some(5),
            },
        ),
    )
    .await
    .expect("listen answers before the deadline")
    .expect("the RPC listener binds");
    let info = worker
        .streams_info(&id)
        .await
        .expect("the listener is registered by the host API");
    let port = info.port.expect("the inferred port is reported");

    let mut client = timeout(TIMEOUT, TcpStream::connect(("127.0.0.1", port)))
        .await
        .expect("the client connects before the deadline")
        .expect("the host listener accepts");
    client
        .write_all(b"listen hello")
        .await
        .expect("the client writes");
    let mut buffer = vec![0_u8; 64];
    let size = timeout(TIMEOUT, client.read(&mut buffer))
        .await
        .expect("the echo arrives before the deadline")
        .expect("the guest echoes the chunk");
    assert_eq!(&buffer[..size], b"listen hello");

    worker
        .streams_close("probe", &id)
        .await
        .expect("the RPC close stops the listener");
}

/// `udp.connect`/`send`/`close` reach a real datagram peer.
#[tokio::test]
async fn a_udp_socket_crosses_the_rpc_boundary_and_reaches_its_peer() {
    let Some(worker) = worker().await else {
        return;
    };
    let peer = UdpSocket::bind("127.0.0.1:0").await.expect("peer binds");
    let port = peer.local_addr().expect("peer address").port();
    let id = timeout(
        TIMEOUT,
        worker.udp_connect(
            "probe",
            &UdpSpec {
                address: "127.0.0.1".to_string(),
                port: Some(port),
                local_address: None,
                local_port: None,
                broadcast: false,
                ttl: None,
            },
        ),
    )
    .await
    .expect("udp connect answers before the deadline")
    .expect("the RPC socket opens");

    worker
        .udp_send("probe", &id, b"rpc datagram", None)
        .await
        .expect("the guest sends through the RPC");
    let mut buffer = [0_u8; 64];
    let (size, _) = timeout(TIMEOUT, peer.recv_from(&mut buffer))
        .await
        .expect("the peer reads before the deadline")
        .expect("the datagram arrives");
    assert_eq!(&buffer[..size], b"rpc datagram");

    worker.udp_close("probe", &id).await.expect("closed");
}

/// `udp.listen` binds a real socket and the app echoes the datagram back.
#[tokio::test]
async fn a_udp_listener_opened_over_rpc_serves_a_real_client() {
    let Some(worker) = worker().await else {
        return;
    };
    let id = timeout(
        TIMEOUT,
        worker.udp_listen(
            "probe",
            &UdpListenerSpec {
                address: Some("127.0.0.1".to_string()),
                port: Some(0),
                broadcast: false,
                max_datagram: None,
            },
        ),
    )
    .await
    .expect("udp listen answers before the deadline")
    .expect("the RPC listener binds");
    let port = worker
        .streams_info(&id)
        .await
        .expect("the listener is registered")
        .port
        .expect("the inferred port is reported");

    let client = UdpSocket::bind("127.0.0.1:0").await.expect("client binds");
    client
        .send_to(b"udp listen hello", ("127.0.0.1", port))
        .await
        .expect("the client sends");
    let mut buffer = [0_u8; 64];
    let (size, _) = timeout(TIMEOUT, client.recv_from(&mut buffer))
        .await
        .expect("the echo arrives before the deadline")
        .expect("the guest echoes the datagram");
    assert_eq!(&buffer[..size], b"udp listen hello");

    worker.udp_close("probe", &id).await.expect("closed");
}

/// `dns.serve`/`update`/`stop` answer a real UDP query through the RPC.
#[tokio::test]
async fn an_authoritative_zone_served_over_rpc_answers_a_real_query() {
    let Some(worker) = worker().await else {
        return;
    };
    let id = timeout(
        TIMEOUT,
        worker.dns_serve(
            "probe",
            &DnsZone {
                origin: "example.test.".to_string(),
                address: Some("127.0.0.1".to_string()),
                port: Some(0),
                records: vec![DnsRecord {
                    name: "@".to_string(),
                    record_type: DnsRecordType::A,
                    ttl: 60,
                    data: "192.0.2.10".to_string(),
                    priority: None,
                }],
                soa: Some(DnsSoa {
                    primary_ns: "ns1.example.test.".to_string(),
                    admin: "hostmaster.example.test.".to_string(),
                    serial: 1,
                    refresh: 3600,
                    retry: 600,
                    expire: 86400,
                    minimum_ttl: 300,
                }),
            },
        ),
    )
    .await
    .expect("dns serve answers before the deadline")
    .expect("the RPC zone binds");
    let port = worker
        .streams_info(&id)
        .await
        .expect("the zone is registered")
        .port
        .expect("the inferred port is reported");

    let client = UdpSocket::bind("127.0.0.1:0").await.expect("client binds");
    let mut buffer = [0_u8; 512];
    client
        .send_to(&query("example.test.", TYPE_A), ("127.0.0.1", port))
        .await
        .expect("query sent");
    let (size, _) = timeout(TIMEOUT, client.recv_from(&mut buffer))
        .await
        .expect("the answer arrives before the deadline")
        .expect("the host answers");
    assert_eq!(u16::from_be_bytes([buffer[6], buffer[7]]), 1);
    assert_eq!(&buffer[size - 4..size], &[192, 0, 2, 10]);

    worker
        .dns_update(
            "probe",
            &id,
            &DnsZone {
                origin: "example.test.".to_string(),
                address: Some("127.0.0.1".to_string()),
                port: Some(0),
                records: vec![DnsRecord {
                    name: "@".to_string(),
                    record_type: DnsRecordType::A,
                    ttl: 60,
                    data: "192.0.2.11".to_string(),
                    priority: None,
                }],
                // The SOA retry/expire/minimum survive the RPC JSON round-trip;
                // a dropped field here would silently renumber the zone.
                soa: Some(DnsSoa {
                    primary_ns: "ns1.example.test.".to_string(),
                    admin: "hostmaster.example.test.".to_string(),
                    serial: 2,
                    refresh: 3600,
                    retry: 600,
                    expire: 86400,
                    minimum_ttl: 300,
                }),
            },
        )
        .await
        .expect("the RPC update replaces the zone");
    client
        .send_to(&query("example.test.", TYPE_A), ("127.0.0.1", port))
        .await
        .expect("query sent");
    let (size, _) = timeout(TIMEOUT, client.recv_from(&mut buffer))
        .await
        .expect("the answer arrives before the deadline")
        .expect("the host answers");
    assert_eq!(&buffer[size - 4..size], &[192, 0, 2, 11]);

    worker.dns_stop("probe", &id).await.expect("stopped");
}

/// `raw.open` opens a real ICMP socket (or names the missing privilege).
#[tokio::test]
async fn a_raw_socket_crosses_the_rpc_boundary() {
    let Some(worker) = worker().await else {
        return;
    };
    match timeout(
        TIMEOUT,
        worker.raw_open(
            "probe",
            &RawSpec {
                transport: RawTransport::Icmp,
                address: Some("127.0.0.1".to_string()),
                port: None,
                ip_protocol: None,
            },
        ),
    )
    .await
    .expect("raw open answers before the deadline")
    {
        Ok(id) => {
            worker
                .raw_send("probe", &id, &icmp_echo(), Some("127.0.0.1"))
                .await
                .expect("the guest sends a real ICMP packet");
            worker.raw_close("probe", &id).await.expect("closed");
        }
        Err(error) => {
            let text = error.to_string();
            assert!(
                text.contains("CAP_NET_RAW") || text.contains("permitted"),
                "a raw socket must fail with the missing privilege named: {text}"
            );
        }
    }
}

fn query(name: &str, rtype: u16) -> Vec<u8> {
    let mut out = vec![0x12, 0x34, 0x01, 0x00, 0x00, 0x01, 0, 0, 0, 0, 0, 0];
    for label in name.trim_end_matches('.').split('.') {
        out.push(u8::try_from(label.len()).expect("label"));
        out.extend_from_slice(label.as_bytes());
    }
    out.push(0);
    out.extend_from_slice(&rtype.to_be_bytes());
    out.extend_from_slice(&CLASS_IN.to_be_bytes());
    out
}

/// One ICMP echo request (type 8, code 0) with a valid checksum.
fn icmp_echo() -> Vec<u8> {
    let mut packet = vec![8, 0, 0, 0, 0x12, 0x34, 0x00, 0x01];
    packet.extend_from_slice(b"ferris");
    let sum = checksum(&packet);
    packet[2..4].copy_from_slice(&sum.to_be_bytes());
    packet
}

fn checksum(data: &[u8]) -> u16 {
    let mut sum = 0_u32;
    for pair in data.chunks(2) {
        let word = if pair.len() == 2 {
            u16::from_be_bytes([pair[0], pair[1]])
        } else {
            u16::from(pair[0]) << 8
        };
        sum = sum.wrapping_add(u32::from(word));
    }
    while sum >> 16 != 0 {
        sum = (sum & 0xffff) + (sum >> 16);
    }
    let folded = u16::try_from(sum & 0xffff).expect("masked to 16 bits");
    !folded
}
