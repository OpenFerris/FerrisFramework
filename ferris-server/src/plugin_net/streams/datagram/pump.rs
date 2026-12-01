//! The receive loop shared by UDP and raw sockets.

use std::fmt::Write as _;
use std::net::SocketAddr;
use std::sync::Arc;

use ferris_wasm::PluginStore;
use tokio::net::UdpSocket;
use tokio::task::AbortHandle;

/// Pump one UDP or raw socket: receive, call `handle-datagram`, write the reply.
///
/// The receive buffer and the printable peer are allocated once per socket and
/// reused: the datagram handed to the guest is a **borrow** of that buffer
/// (`handle-datagram` takes `list<u8>`; the generated record's own copy happens
/// at the boundary), so a steady datagram flow allocates nothing per datagram.
pub(super) fn spawn_udp_pump(
    store: Arc<PluginStore>,
    app: String,
    id: String,
    socket: Arc<UdpSocket>,
    connected: bool,
    max: usize,
) -> AbortHandle {
    let task = tokio::spawn(async move {
        let mut buffer = vec![0_u8; max];
        // The peer as the guest sees it, kept across iterations so only the
        // digits are rewritten.
        let mut peer = String::new();
        loop {
            let received = if connected {
                socket.recv(&mut buffer).await.map(|n| (n, None))
            } else {
                socket
                    .recv_from(&mut buffer)
                    .await
                    .map(|(n, peer)| (n, Some(peer)))
            };
            let (size, from) = match received {
                Ok(value) => value,
                Err(error) => {
                    tracing::debug!(app = %app, stream = %id, error = %error, "datagram socket stopped");
                    break;
                }
            };
            peer.clear();
            let reply_to = match from {
                Some(address) => {
                    let _ = write!(peer, "{address}");
                    Some(address)
                }
                None => match socket.peer_addr() {
                    Ok(address) => {
                        let _ = write!(peer, "{address}");
                        Some(address)
                    }
                    Err(error) => {
                        tracing::debug!(app = %app, stream = %id, error = %error, "datagram peer is unknown");
                        None
                    }
                },
            };
            // Borrowed for the duration of the call; the buffer is not touched
            // until the next `recv`.
            let call = store
                .handle_datagram(&app, &id, &buffer[..size], &peer)
                .await
                .map_err(|e| anyhow::anyhow!("{e}"));
            let reply = match call {
                Ok(reply) => reply,
                Err(error) => {
                    tracing::warn!(app = %app, stream = %id, error = %error, "handle-datagram failed");
                    continue;
                }
            };
            if reply.is_empty() {
                continue;
            }
            if reply.len() > max {
                tracing::warn!(
                    app = %app, stream = %id, size = reply.len(), cap = max,
                    "handle-datagram reply exceeds the socket cap and was dropped"
                );
                continue;
            }
            let sent = send_reply(&socket, &reply, reply_to).await;
            if let Err(error) = sent {
                tracing::debug!(app = %app, stream = %id, error = %error, "datagram reply failed");
            }
        }
    });
    task.abort_handle()
}

/// Send one reply back to `destination` (the datagram's sender), or through the
/// connected socket when the peer is not known.
pub(super) async fn send_reply(
    socket: &UdpSocket,
    reply: &[u8],
    destination: Option<SocketAddr>,
) -> std::io::Result<()> {
    match destination {
        Some(destination) => socket.send_to(reply, destination).await.map(|_| ()),
        None => socket.send(reply).await.map(|_| ()),
    }
}
