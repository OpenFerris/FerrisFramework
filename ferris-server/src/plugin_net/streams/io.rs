//! The two halves every transport implements.
//!
//! The pump polls a read half and a write half at the same time, and
//! `tokio::select!` cannot hold two `&mut` borrows of one value — hence two
//! traits instead of one. `tcp`/`tls` wrap the halves of an `AsyncRead +
//! AsyncWrite` stream; `ws`/`wss` wrap the `Stream`/`Sink` pair of a
//! `WebSocketStream`, which is the same shape.

use anyhow::{Context, Result};
use async_trait::async_trait;
use futures_util::stream::{SplitSink, SplitStream};
use futures_util::{SinkExt, StreamExt};
use tokio::io::{AsyncRead, AsyncReadExt, AsyncWrite, AsyncWriteExt};
use tokio_tungstenite::WebSocketStream;
use tokio_tungstenite::tungstenite::Message;

/// The reading half of one stream, whatever the wire protocol is.
///
/// The pump owns the two halves separately because it polls both at once: a
/// single value would be borrowed twice by `tokio::select!`. `next` fills the
/// pump's scratch buffer (cleared on every call) and answers `false` for a
/// clean end of stream (EOF, a WebSocket Close frame); `Err` is a failure that
/// must be reported as `error`.
///
/// The scratch buffer is owned by the pump, so one `Vec` per stream is reused
/// for every frame instead of allocating a fresh `Vec` per read.
#[async_trait]
pub(super) trait ChunkSource: Send {
    /// Fill `out` with the next chunk and answer whether one was read.
    async fn next(&mut self, out: &mut Vec<u8>) -> Result<bool>;
}

/// The writing half of one stream, whatever the wire protocol is.
#[async_trait]
pub(super) trait ChunkSink: Send {
    /// Write one chunk to the peer, awaiting the socket (backpressure).
    ///
    /// The chunk is taken by value: the pump already owns it, so the transport
    /// moves it into the frame instead of copying it.
    async fn write(&mut self, bytes: Vec<u8>) -> Result<()>;
    /// Best-effort graceful close: flush the wire, then announce the end.
    async fn close(&mut self);
}

/// The reading half of a raw byte stream (`tcp`/`tls`).
pub(super) struct ByteSource<S> {
    reader: tokio::io::ReadHalf<S>,
    /// Reused between reads so a steady stream does not allocate per chunk.
    buffer: Vec<u8>,
}

#[async_trait]
impl<S> ChunkSource for ByteSource<S>
where
    S: AsyncRead + AsyncWrite + Send,
{
    async fn next(&mut self, out: &mut Vec<u8>) -> Result<bool> {
        let read = self
            .reader
            .read(&mut self.buffer)
            .await
            .context("reading from the peer")?;
        if read == 0 {
            return Ok(false);
        }
        out.clear();
        // Copied into the pump's scratch buffer, never allocated: a TCP read
        // has to land somewhere, and the socket read already wrote this frame
        // once into `self.buffer`.
        out.extend_from_slice(&self.buffer[..read]);
        Ok(true)
    }
}

/// The writing half of a raw byte stream (`tcp`/`tls`).
pub(super) struct ByteSink<S> {
    writer: tokio::io::WriteHalf<S>,
}

#[async_trait]
impl<S> ChunkSink for ByteSink<S>
where
    S: AsyncRead + AsyncWrite + Send,
{
    async fn write(&mut self, bytes: Vec<u8>) -> Result<()> {
        self.writer
            .write_all(&bytes)
            .await
            .context("writing to the peer")
    }

    async fn close(&mut self) {
        let _ = self.writer.shutdown().await;
    }
}

/// Split a raw byte stream into the pair the pump drives.
pub(super) fn byte_stream<S>(stream: S, max_frame: usize) -> (ByteSource<S>, ByteSink<S>)
where
    S: AsyncRead + AsyncWrite,
{
    let (reader, writer) = tokio::io::split(stream);
    (
        ByteSource {
            reader,
            buffer: vec![0u8; max_frame.max(1)],
        },
        ByteSink { writer },
    )
}

/// The reading half of a WebSocket connection.
///
/// Text and binary frames are the peer's chunks. Ping/Pong are protocol
/// housekeeping (tungstenite answers a Ping itself) and never reach the guest,
/// which is why the guest cannot observe them as data.
pub(super) struct WsSource<S> {
    stream: SplitStream<WebSocketStream<S>>,
}

#[async_trait]
impl<S> ChunkSource for WsSource<S>
where
    S: AsyncRead + AsyncWrite + Unpin + Send,
{
    async fn next(&mut self, out: &mut Vec<u8>) -> Result<bool> {
        out.clear();
        loop {
            let Some(message) = self.stream.next().await else {
                return Ok(false);
            };
            match message.context("reading a websocket frame")? {
                Message::Text(text) => {
                    out.extend_from_slice(text.as_str().as_bytes());
                    return Ok(true);
                }
                Message::Binary(bytes) => {
                    // One copy into the pump's scratch buffer; the frame's
                    // `Bytes` cannot be handed out because it is owned by this
                    // future's loop body.
                    out.extend_from_slice(&bytes);
                    return Ok(true);
                }
                Message::Close(_) => return Ok(false),
                // Ping/Pong are the protocol's (`tungstenite` answers a Ping
                // itself) and a raw frame is not a message this layer creates.
                Message::Ping(_) | Message::Pong(_) | Message::Frame(_) => {}
            }
        }
    }
}

/// The writing half of a WebSocket connection.
pub(super) struct WsSink<S> {
    sink: SplitSink<WebSocketStream<S>, Message>,
}

#[async_trait]
impl<S> ChunkSink for WsSink<S>
where
    S: AsyncRead + AsyncWrite + Unpin + Send,
{
    async fn write(&mut self, bytes: Vec<u8>) -> Result<()> {
        // `Vec<u8> -> Bytes` is the frame's own allocation, not a copy, and
        // `SinkExt::send` flushes into the socket, so a slow peer backs the
        // guest's `io::send-stream` up instead of growing a buffer here.
        self.sink
            .send(Message::binary(bytes))
            .await
            .context("writing a websocket frame")
    }

    async fn close(&mut self) {
        // The Close frame is the protocol's clean shutdown; a peer that already
        // went away makes the write fail, which is not an error of ours.
        let _ = self.sink.close().await;
    }
}

/// Split a completed WebSocket handshake into the pair the pump drives.
pub(super) fn websocket_stream<S>(socket: WebSocketStream<S>) -> (WsSource<S>, WsSink<S>)
where
    S: AsyncRead + AsyncWrite + Unpin,
{
    let (sink, stream) = socket.split();
    (WsSource { stream }, WsSink { sink })
}
