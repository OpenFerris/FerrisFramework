//! The app's HTTP boundary: the host's byte-body [`Request`]/[`Response`] and
//! the generated `stream<u8>` records the guest sees.
//!
//! The WIT (`ferris:framework@0.4.0`) carries the app bodies as `stream<u8>`:
//! `types.request.body` on the way in and `types.response.body` on the way out.
//! A `StreamReader` only makes sense while its store is locked and the
//! component-model event loop is running, so it must never escape
//! [`crate::plugin`]:
//!
//! * **in** — the host request owns a `Vec<u8>`; [`lower_request`] moves it into
//!   a [`StreamReader`] producer inside the same `run_concurrent` pass that
//!   calls the export. The guest may read it as a stream, but the host already
//!   buffered it (the server enforces the route limit before the boundary), so
//!   this is **not** a zero-copy request path.
//! * **out** — the export returns a `StreamReader<u8>`; [`drain_response`]
//!   pipes it into a byte sink and waits for the end of the stream **before the
//!   instance lock is released**. The returned host [`Response`] is therefore
//!   buffered: the server forwards it to axum as one body, not as a live
//!   stream. True end-to-end response streaming would have to keep the store
//!   locked for the whole body lifetime, which is a separate design.
//!
//! Both helpers run on an [`Accessor`], so every synthetic entry point
//! (lifecycle hooks, Virtual `DocType`/`DocField`) goes through the same
//! conversion and gets a real — possibly empty — stream, never a missing body.
//!
//! # Failure modes
//!
//! A `StreamReader` that is dropped without being closed leaks its in-store
//! transmit handle (documented on the wasmtime type). [`lower_request`] hands
//! the reader to the guest, which owns it from then on; [`drain_response`]
//! consumes it with `pipe`, which transfers it to the store. A guest that
//! returns a reader and never writes to it, and never drops the writer, parks
//! this future forever: wasmtime does not run the epoch timer while a guest is
//! suspended on a stream, so the per-call deadline cannot interrupt it. That is
//! the residual limitation of buffering the body at the boundary.

use std::pin::Pin;
use std::task::{Context, Poll};

use tokio::sync::oneshot;
use wasmtime::StoreContextMut;
use wasmtime::component::{Accessor, HasData, Source, StreamConsumer, StreamReader, StreamResult};

use crate::ferris::framework::types as wit;

use crate::{Request, Response};

/// Lower a host [`Request`] into the generated `types.request`, moving its body
/// into a `stream<u8>` producer registered on the store.
///
/// # Errors
///
/// Returns a wasmtime error when the store cannot register the stream (the
/// resource table is full or concurrency is disabled).
pub fn lower_request<T, D>(
    accessor: &Accessor<T, D>,
    request: Request,
) -> wasmtime::Result<wit::Request>
where
    T: Send + 'static,
    D: HasData + ?Sized,
{
    let Request {
        method,
        path,
        query,
        headers,
        body,
        client_identity,
    } = request;
    accessor.with(|mut access| {
        let body = StreamReader::new(&mut access, body)?;
        Ok(wit::Request {
            method,
            path,
            query,
            headers,
            body,
            client_identity,
        })
    })
}

/// Drain the guest's response stream into the host [`Response`].
///
/// Must be awaited inside the `run_concurrent` pass that produced `response`,
/// before the instance lock is dropped: the reader belongs to that store and
/// the guest's writer task only makes progress while the event loop runs.
///
/// # Errors
///
/// Returns a wasmtime error when the reader cannot be piped into the sink or
/// when the sink ends without delivering the body.
pub async fn drain_response<T, D>(
    accessor: &Accessor<T, D>,
    response: wit::Response,
) -> wasmtime::Result<Response>
where
    T: Send + 'static,
    D: HasData + ?Sized,
{
    let wit::Response {
        status,
        headers,
        body,
    } = response;
    let (sink, done) = VecSink::new();
    // `pipe` consumes the reader, so no close is needed (and none is possible)
    // afterwards: the store owns it and drops it with the sink.
    accessor.with(|access| body.pipe(access, sink))?;
    let body = done
        .await
        .map_err(|_| wasmtime::Error::msg("the app's response stream ended without a body"))?;
    Ok(Response {
        status,
        headers,
        body,
    })
}

/// A consumer that appends every chunk to an owned buffer and hands it back
/// when the stream ends.
///
/// The bytes are copied once out of the writer's buffer (`Source::as_direct`
/// exposes the guest's own memory), so the guest never needs a host-allocated
/// destination.
struct VecSink {
    out: Vec<u8>,
    done: Option<oneshot::Sender<Vec<u8>>>,
}

impl VecSink {
    fn new() -> (Self, oneshot::Receiver<Vec<u8>>) {
        let (done, wait) = oneshot::channel();
        (
            Self {
                out: Vec::new(),
                done: Some(done),
            },
            wait,
        )
    }

    /// Complete the exchange once, handing the drained bytes to the waiter.
    fn finish(&mut self) {
        if let Some(done) = self.done.take() {
            let _ = done.send(std::mem::take(&mut self.out));
        }
    }
}

impl<T: Send + 'static> StreamConsumer<T> for VecSink {
    type Item = u8;

    fn poll_consume(
        mut self: Pin<&mut Self>,
        _cx: &mut Context<'_>,
        store: StoreContextMut<T>,
        source: Source<'_, u8>,
        finish: bool,
    ) -> Poll<wasmtime::Result<StreamResult>> {
        let me = &mut *self;
        let mut direct = source.as_direct(store);
        let chunk = direct.remaining();
        let count = chunk.len();
        me.out.extend_from_slice(chunk);
        direct.mark_read(count);
        if finish {
            me.finish();
            return Poll::Ready(Ok(StreamResult::Dropped));
        }
        Poll::Ready(Ok(StreamResult::Completed))
    }
}

impl Drop for VecSink {
    /// The store drops the consumer when the stream ends, so this is the
    /// normal completion signal: a writer that simply goes away never produces
    /// a final `poll_consume` with `finish`.
    fn drop(&mut self) {
        self.finish();
    }
}
