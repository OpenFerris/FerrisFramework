//! Address parsing and the boot-time listener binding.

use super::raw::split_authority;
use super::websocket::parse_ws_uri;

use super::*;
use ferris_wasm::descriptor::{NetworkSpec, RouteKind, RouteSpec};
use ferris_wasm::{RuntimeConfig, SharedRuntime, StreamListen, StreamTransport};

fn network(routes: Vec<RouteSpec>) -> NetworkSpec {
    NetworkSpec {
        capabilities: Vec::new(),
        routes,
        auth_mode: ferris_wasm::RouteAuth::None,
        http_policy: None,
        tls_client: None,
        tls_server: None,
    }
}

fn stream_route(id: &str, listener: Option<StreamTransport>) -> RouteSpec {
    RouteSpec {
        id: id.to_string(),
        method: "*".to_string(),
        path: format!("/{id}"),
        kind: RouteKind::Stream,
        auth: None,
        body_limit: None,
        tls_server: None,
        listener: listener.map(|transport| {
            StreamListen {
                transport,
                address: Some(format!("/{id}")),
                port: None,
                tls: None,
                auth: None,
                max_frame: None,
                idle_timeout_seconds: None,
            }
            .into()
        }),
    }
}

/// A transport over an empty store: `bind_declared_listeners` only reaches
/// the store for a listener it actually binds.
async fn transport() -> ServerStreams {
    let runtime = Arc::new(
        SharedRuntime::new(RuntimeConfig {
            enable_epoch_interrupts: false,
            ..Default::default()
        })
        .expect("SharedRuntime"),
    );
    let pool = ferris_db::memory_db().await.expect("in-memory sqlite pool");
    ServerStreams::new(Arc::new(PluginStore::new(runtime, pool)), None)
}

/// A declared WebSocket listener is an HTTP upgrade: the router mounts it, so
/// the boot phase must not report it as an unavailable socket.
#[tokio::test]
async fn a_declared_websocket_listener_is_left_to_the_router() {
    let transport = transport().await;
    let declarations = vec![(
        "app".to_string(),
        network(vec![stream_route("live", Some(StreamTransport::Websocket))]),
    )];
    let failures = bind_declared_listeners(&transport, &declarations).await;
    assert!(failures.is_empty(), "{failures:?}");
    assert_eq!(transport.live(), 0, "no socket is bound for an upgrade");
}

/// A `%stream` route with no listener has no address the host could serve:
/// that is reported, never silently ignored.
#[tokio::test]
async fn a_stream_route_without_a_listener_is_reported() {
    let transport = transport().await;
    let declarations = vec![(
        "app".to_string(),
        network(vec![stream_route("orphan", None)]),
    )];
    let failures = bind_declared_listeners(&transport, &declarations).await;
    assert_eq!(failures.len(), 1);
    assert_eq!(failures[0].1, "orphan");
    assert!(failures[0].2.contains("listener"), "{:?}", failures[0]);
}

#[test]
fn an_authority_is_split_with_or_without_a_scheme() {
    assert_eq!(
        split_authority("tcp://127.0.0.1:7000", Some("tcp://")).unwrap(),
        ("127.0.0.1".to_string(), 7000)
    );
    assert_eq!(
        split_authority("127.0.0.1:7000", None).unwrap(),
        ("127.0.0.1".to_string(), 7000)
    );
    assert_eq!(
        split_authority("tls://[::1]:7001", Some("tls://")).unwrap(),
        ("::1".to_string(), 7001)
    );
}

#[test]
fn a_missing_port_or_the_wrong_scheme_is_refused() {
    assert!(split_authority("tcp://127.0.0.1", Some("tcp://")).is_err());
    assert!(split_authority("ws://127.0.0.1:1", Some("tcp://")).is_err());
    assert!(split_authority("127.0.0.1:notaport", None).is_err());
    assert!(split_authority(":7000", None).is_err());
}

#[test]
fn a_websocket_uri_yields_the_authority_it_dials() {
    assert_eq!(
        parse_ws_uri("ws://127.0.0.1:9000/echo?x=1").unwrap(),
        ("127.0.0.1".to_string(), 9000, false)
    );
    assert_eq!(
        parse_ws_uri("wss://socket.example.test/live").unwrap(),
        ("socket.example.test".to_string(), 443, true)
    );
    assert_eq!(
        parse_ws_uri("ws://socket.example.test").unwrap(),
        ("socket.example.test".to_string(), 80, false)
    );
    assert_eq!(
        parse_ws_uri("wss://[::1]:9443/live").unwrap(),
        ("::1".to_string(), 9443, true)
    );
}

#[test]
fn a_non_websocket_uri_is_refused_instead_of_guessed() {
    for raw in ["tcp://127.0.0.1:9000", "https://host/", "127.0.0.1:9000"] {
        assert!(parse_ws_uri(raw).is_err(), "`{raw}` is not a websocket URI");
    }
    assert!(parse_ws_uri("ws://").is_err());
    assert!(parse_ws_uri("ws://host:notaport/").is_err());
}

// -- the source/sink contract behind the pump --------------------------------

use super::core::inbound_frames;
use super::io::{ChunkSink, ChunkSource, byte_stream, websocket_stream};
use futures_util::{SinkExt, StreamExt};
use tokio::io::{AsyncWriteExt, duplex};
use tokio_tungstenite::WebSocketStream;
use tokio_tungstenite::tungstenite::Message;
use tokio_tungstenite::tungstenite::protocol::Role;

/// A TCP/TLS read half fills the pump's scratch buffer up to `max_frame`,
/// yields the peer's bytes in the same order and reports EOF exactly once.
/// This is the contract that makes the `max_frame` slicing in the pump
/// lossless: the source never truncates a read.
#[tokio::test]
async fn a_byte_source_fills_one_scratch_buffer_and_preserves_every_byte() {
    const MAX_FRAME: usize = 64 * 1024;
    let (mut peer, local) = duplex(4 * MAX_FRAME);
    let (mut source, _sink) = byte_stream(local, MAX_FRAME);
    let payload: Vec<u8> = (0..3 * MAX_FRAME + 123)
        .map(|i| u8::try_from(i % 251).expect("`i % 251` fits a byte"))
        .collect();
    let expected = payload.clone();
    let writer = tokio::spawn(async move {
        peer.write_all(&payload).await.expect("write the payload");
        peer.shutdown().await.expect("half-close");
    });

    let mut scratch: Vec<u8> = Vec::with_capacity(MAX_FRAME);
    let mut received: Vec<u8> = Vec::with_capacity(expected.len());
    let mut reads = 0;
    loop {
        let more = source.next(&mut scratch).await.expect("read the peer");
        if !more {
            break;
        }
        reads += 1;
        assert!(!scratch.is_empty(), "a successful read carries bytes");
        assert!(
            scratch.len() <= MAX_FRAME,
            "one read never exceeds the buffer the source was built with"
        );
        assert!(
            scratch.capacity() <= MAX_FRAME,
            "the scratch buffer is reused, never grown per frame"
        );
        received.extend_from_slice(&scratch);
    }
    writer.await.expect("writer");
    assert!(reads >= 3, "the payload spans several frames: {reads}");
    assert_eq!(received, expected, "concatenating the frames is lossless");

    // The second read past the end is still a clean EOF, not an error.
    assert!(!source.next(&mut scratch).await.expect("second EOF"));
}

/// A WebSocket frame of any kind lands in the same scratch buffer, an empty
/// binary frame is distinguishable from EOF, and a Close frame ends the stream.
#[tokio::test]
async fn a_websocket_source_moves_frames_into_the_scratch_buffer() {
    let (client_half, server_half) = duplex(64 * 1024);
    let client = WebSocketStream::from_raw_socket(client_half, Role::Client, None).await;
    let mut server = WebSocketStream::from_raw_socket(server_half, Role::Server, None).await;
    let (mut source, mut sink) = websocket_stream(client);

    let mut scratch = Vec::new();
    server
        .send(Message::Text("hola".into()))
        .await
        .expect("text frame");
    assert!(source.next(&mut scratch).await.expect("text"));
    assert_eq!(scratch, b"hola".to_vec());

    server
        .send(Message::Binary(vec![0_u8, 1, 2, 255].into()))
        .await
        .expect("binary frame");
    assert!(source.next(&mut scratch).await.expect("binary"));
    assert_eq!(scratch, vec![0, 1, 2, 255]);

    // An empty frame is "a chunk with no bytes", not the end of the stream;
    // the pump skips the guest call for it.
    server
        .send(Message::Binary(Vec::new().into()))
        .await
        .expect("empty frame");
    assert!(source.next(&mut scratch).await.expect("empty frame"));
    assert_eq!(scratch, Vec::<u8>::new());

    // The guest's chunk is moved into one binary frame, byte for byte.
    sink.write(vec![9, 8, 7]).await.expect("write a chunk");
    match server.next().await {
        Some(Ok(Message::Binary(bytes))) => assert_eq!(bytes, vec![9, 8, 7]),
        other => panic!("expected one binary frame, got {other:?}"),
    }

    server
        .send(Message::Close(None))
        .await
        .expect("close frame");
    assert!(!source.next(&mut scratch).await.expect("close is EOF"));
}

/// The pump's `max_frame` split never truncates a peer chunk: every slice fits
/// the cap and concatenating them reproduces the message exactly. An empty
/// chunk produces no guest call.
#[test]
fn an_inbound_frame_is_split_without_losing_or_truncating_a_byte() {
    let chunk: Vec<u8> = (0..3 * 1024 + 7)
        .map(|i| u8::try_from(i % 251).expect("`i % 251` fits a byte"))
        .collect();
    for max_frame in [1_usize, 1024, 64 * 1024] {
        let slices: Vec<&[u8]> = inbound_frames(&chunk, max_frame).collect();
        assert!(
            slices.iter().all(|slice| slice.len() <= max_frame),
            "no slice exceeds the cap"
        );
        assert_eq!(slices.concat(), chunk, "the slices reassemble the frame");
        assert_eq!(
            slices.len(),
            chunk.len().div_ceil(max_frame),
            "the frame is delivered in the minimum number of slices"
        );
    }
    assert_eq!(
        inbound_frames(&[], 1024).count(),
        0,
        "an empty chunk is not delivered to the guest"
    );
}
