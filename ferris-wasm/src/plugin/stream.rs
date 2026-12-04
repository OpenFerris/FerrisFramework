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
//!   bounded and buffered: at most [`StreamLimits::max_bytes`] are accepted and
//!   the server forwards the result to axum as one body, not as a live stream.
//!   True end-to-end response streaming would have to keep the store locked for
//!   the whole body lifetime, which is a separate design.
//!
//! Both helpers run on an [`Accessor`], so every synthetic entry point
//! (lifecycle hooks, Virtual `DocType`/`DocField`) goes through the same
//! conversion and gets a real — possibly empty — stream, never a missing body.
//!
//! # Failure modes and recovery
//!
//! A `StreamReader` that is dropped without being closed leaks its in-store
//! transmit handle (documented on the wasmtime type). [`lower_request`] hands
//! the reader to the guest, which owns it from then on; [`drain_response`]
//! consumes it with `pipe`, which transfers it to the store.
//!
//! The outbound drain is bounded twice:
//!
//! * **bytes** — [`VecSink`] refuses a chunk that would exceed
//!   [`StreamLimits::max_bytes`], completes the exchange with a
//!   [`ResponseTooLarge`] marker and never grows the buffer further. The caller
//!   turns that into a trap-shaped `500` (so the pool replaces the poisoned
//!   instance); a truncated `200` is never returned.
//! * **time** — the wait for the sink is wrapped in
//!   `tokio::time::timeout`. wasmtime does not run the epoch timer while a
//!   guest is suspended on a stream, so the per-call epoch budget cannot
//!   interrupt a writer that never completes; this wall-clock deadline can.
//!   Expiry completes with a [`ResponseStreamTimeout`] marker, the call is
//!   classified as [`crate::WasmError::Timeout`] (504), and `call_in` marks the
//!   instance poisoned so the pool drops the still-registered stream and
//!   replaces the store. A timed-out instance is never reused.

use std::fmt;
use std::pin::Pin;
use std::task::{Context, Poll};

use tokio::sync::oneshot;
use wasmtime::StoreContextMut;
use wasmtime::component::{Accessor, HasData, Source, StreamConsumer, StreamReader, StreamResult};

use crate::ferris::framework::types as wit;
use crate::runtime::StreamLimits;

use crate::{Request, Response};

/// Marker carried in a `wasmtime::Error` when the response drain exceeded its
/// wall-clock deadline.
///
/// [`crate::plugin::call`] downcasts it to the typed
/// [`crate::WasmError::Timeout`] (504) instead of classifying a generic trap.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) struct ResponseStreamTimeout {
    /// The configured deadline, in milliseconds.
    pub(crate) timeout_ms: u64,
}

impl fmt::Display for ResponseStreamTimeout {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(
            f,
            "the app's response stream did not complete within {} ms",
            self.timeout_ms
        )
    }
}

impl std::error::Error for ResponseStreamTimeout {}

/// Marker carried in a `wasmtime::Error` when the response exceeds the
/// configured byte cap.
///
/// [`crate::plugin::call`] turns it into a trap-shaped plugin error (500) that
/// makes the pool replace the poisoned instance; the body is never truncated
/// into a successful response.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) struct ResponseTooLarge {
    /// The configured cap.
    pub(crate) max_bytes: usize,
    /// The length the stream would have reached, at least.
    pub(crate) received: usize,
}

impl fmt::Display for ResponseTooLarge {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(
            f,
            "the app's response body exceeds the {}-byte limit (at least {} bytes)",
            self.max_bytes, self.received
        )
    }
}

impl std::error::Error for ResponseTooLarge {}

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

/// Drain the guest's response stream into the host [`Response`], within
/// `limits`.
///
/// Must be awaited inside the `run_concurrent` pass that produced `response`,
/// before the instance lock is dropped: the reader belongs to that store and
/// the guest's writer task only makes progress while the event loop runs.
///
/// The drain is bounded by [`StreamLimits::max_bytes`] and
/// [`StreamLimits::timeout_ms`]. On either failure the returned error carries a
/// marker [`ResponseStreamTimeout`] / [`ResponseTooLarge`] that the caller
/// classifies and that poisons the instance (the store is no longer reusable).
///
/// # Errors
///
/// Returns a wasmtime error when the reader cannot be piped into the sink, when
/// the sink ends without delivering the body, when the body exceeds the cap, or
/// when the stream does not complete before the deadline.
pub async fn drain_response<T, D>(
    accessor: &Accessor<T, D>,
    response: wit::Response,
    limits: StreamLimits,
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
    let (sink, done) = VecSink::new(limits.max_bytes);
    // `pipe` consumes the reader, so no close is needed (and none is possible)
    // afterwards: the store owns it and drops it with the sink.
    accessor.with(|access| body.pipe(access, sink))?;
    let body = match tokio::time::timeout(limits.timeout(), done).await {
        Ok(Ok(Ok(body))) => body,
        Ok(Ok(Err(error))) => return Err(wasmtime::Error::new(error)),
        Ok(Err(_)) => {
            return Err(wasmtime::Error::msg(
                "the app's response stream ended without a body",
            ));
        }
        Err(_) => {
            return Err(wasmtime::Error::new(ResponseStreamTimeout {
                timeout_ms: limits.timeout_ms,
            }));
        }
    };
    Ok(Response {
        status,
        headers,
        body,
    })
}

type Drained = std::result::Result<Vec<u8>, ResponseTooLarge>;

/// A consumer that appends every chunk to an owned buffer and hands it back
/// when the stream ends, refusing to grow past its byte cap.
///
/// The bytes are copied once out of the writer's buffer (`Source::as_direct`
/// exposes the guest's own memory), so the guest never needs a host-allocated
/// destination.
struct VecSink {
    out: Vec<u8>,
    max_bytes: usize,
    overflow: Option<ResponseTooLarge>,
    done: Option<oneshot::Sender<Drained>>,
}

impl VecSink {
    fn new(max_bytes: usize) -> (Self, oneshot::Receiver<Drained>) {
        let (done, wait) = oneshot::channel();
        (
            Self {
                out: Vec::new(),
                max_bytes,
                overflow: None,
                done: Some(done),
            },
            wait,
        )
    }

    /// Complete the exchange once. An overflow becomes a typed error instead of
    /// a (truncated) body; otherwise the drained bytes go to the waiter.
    fn finish(&mut self) {
        if let Some(done) = self.done.take() {
            let out = std::mem::take(&mut self.out);
            let _ = done.send(match self.overflow.take() {
                Some(error) => Err(error),
                None => Ok(out),
            });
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
        let received = me.out.len().saturating_add(count);
        if received > me.max_bytes {
            // Refuse without copying a single byte of the overflowing chunk:
            // the caller gets the reason, never a partial body.
            me.overflow.get_or_insert(ResponseTooLarge {
                max_bytes: me.max_bytes,
                received,
            });
            direct.mark_read(count);
            me.finish();
            return Poll::Ready(Ok(StreamResult::Dropped));
        }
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

#[cfg(test)]
mod tests {
    use std::pin::Pin;
    use std::sync::Arc;
    use std::task::{Context, Poll};

    use wasmtime::Store;
    use wasmtime::StoreContextMut;
    use wasmtime::component::{Destination, StreamProducer, StreamReader, StreamResult, VecBuffer};

    use super::{ResponseStreamTimeout, ResponseTooLarge, drain_response, lower_request};
    use crate::Response;
    use crate::host::{HostState, NullHost};
    use crate::runtime::{RuntimeConfig, SharedRuntime, StreamLimits};

    /// An engine with no epoch ticker: these tests drive no guest code, only
    /// the host-produced streams the boundary has to convert.
    fn runtime() -> SharedRuntime {
        SharedRuntime::new(RuntimeConfig {
            enable_epoch_interrupts: false,
            ..Default::default()
        })
        .expect("SharedRuntime")
    }

    /// A host stream whose producer never completes: the guest-side writer that
    /// returns a reader and never closes it.
    struct NeverProducer;

    impl<D: 'static> StreamProducer<D> for NeverProducer {
        type Item = u8;
        type Buffer = VecBuffer<u8>;

        fn poll_produce<'a>(
            self: Pin<&mut Self>,
            _cx: &mut Context<'_>,
            _store: StoreContextMut<'a, D>,
            _destination: Destination<'a, u8, Self::Buffer>,
            _finish: bool,
        ) -> Poll<wasmtime::Result<StreamResult>> {
            Poll::Pending
        }
    }

    /// A 64 KiB body produced by the host is drained completely, in order,
    /// before `drain_response` resolves.
    #[tokio::test]
    async fn a_64k_response_stream_is_drained_completely() {
        let runtime = runtime();
        let mut store = Store::new(runtime.engine(), HostState::new(Arc::new(NullHost)));
        let payload = (0..64 * 1024)
            .map(|i| u8::try_from(i % 251).expect("u8"))
            .collect::<Vec<_>>();
        let expected = payload.clone();

        let response = store
            .run_concurrent(async |accessor| {
                let body = accessor.with(|mut access| StreamReader::new(&mut access, payload))?;
                let response = crate::ferris::framework::types::Response {
                    status: 200,
                    headers: vec![("x-probe".to_string(), "echo".to_string())],
                    body,
                };
                drain_response(accessor, response, StreamLimits::default()).await
            })
            .await
            .expect("the event loop runs")
            .expect("the stream drains");

        assert_eq!(response.status, 200);
        assert_eq!(response.headers, vec![("x-probe".into(), "echo".into())]);
        assert_eq!(response.body, expected, "the 64 KiB body was not drained");
    }

    /// An empty response stream is a zero-length body, not a hang or an error.
    #[tokio::test]
    async fn an_empty_response_stream_is_drained() {
        let runtime = runtime();
        let mut store = Store::new(runtime.engine(), HostState::new(Arc::new(NullHost)));

        let response = store
            .run_concurrent(async |accessor| {
                let body =
                    accessor.with(|mut access| StreamReader::new(&mut access, Vec::new()))?;
                let response = crate::ferris::framework::types::Response {
                    status: 204,
                    headers: vec![],
                    body,
                };
                drain_response(accessor, response, StreamLimits::default()).await
            })
            .await
            .expect("the event loop runs")
            .expect("the empty stream drains");

        assert_eq!(response.status, 204);
        assert_eq!(response.body.len(), 0);
    }

    /// One byte over the cap is refused with a typed marker, and no partial
    /// body is returned: a truncated `200` would be worse than an error.
    #[tokio::test]
    async fn a_response_one_byte_over_the_cap_is_refused() {
        let runtime = runtime();
        let mut store = Store::new(runtime.engine(), HostState::new(Arc::new(NullHost)));
        let limits = StreamLimits::new(16, 5_000);
        let payload = vec![0x7f; limits.max_bytes + 1];

        let error = store
            .run_concurrent(async |accessor| {
                let body = accessor.with(|mut access| StreamReader::new(&mut access, payload))?;
                let response = crate::ferris::framework::types::Response {
                    status: 200,
                    headers: vec![],
                    body,
                };
                drain_response(accessor, response, limits).await
            })
            .await
            .expect("the event loop runs")
            .expect_err("a body over the cap must not be accepted");

        let too_large = error
            .downcast_ref::<ResponseTooLarge>()
            .expect("the error must carry the byte-cap marker");
        assert_eq!(too_large.max_bytes, limits.max_bytes);
        assert_eq!(too_large.received, limits.max_bytes + 1);
    }

    /// A response stream that never completes is cut by the wall-clock
    /// deadline and carries the marker the call layer turns into a 504. This is
    /// the case the epoch budget cannot interrupt.
    #[tokio::test]
    async fn a_never_completing_response_stream_times_out() {
        let runtime = runtime();
        let mut store = Store::new(runtime.engine(), HostState::new(Arc::new(NullHost)));
        let limits = StreamLimits::new(1024, 10);

        let started = std::time::Instant::now();
        let error = store
            .run_concurrent(async |accessor| {
                let body =
                    accessor.with(|mut access| StreamReader::new(&mut access, NeverProducer))?;
                let response = crate::ferris::framework::types::Response {
                    status: 200,
                    headers: vec![],
                    body,
                };
                drain_response(accessor, response, limits).await
            })
            .await
            .expect("the event loop runs")
            .expect_err("a stream that never completes must time out");

        assert!(
            started.elapsed() >= std::time::Duration::from_millis(10),
            "the drain returned before the deadline: {started:?}"
        );
        let timeout = error
            .downcast_ref::<ResponseStreamTimeout>()
            .expect("the error must carry the timeout marker");
        assert_eq!(timeout.timeout_ms, limits.timeout_ms);
    }

    /// The host request is lowered into the generated record with its body
    /// intact; the generated reader is what the guest would consume.
    #[tokio::test]
    async fn a_host_request_is_lowered_with_its_body() {
        let runtime = runtime();
        let mut store = Store::new(runtime.engine(), HostState::new(Arc::new(NullHost)));
        let payload = vec![0xab; 64 * 1024];

        let mut lowered = store
            .run_concurrent(async |accessor| {
                lower_request(
                    accessor,
                    crate::Request {
                        method: "POST".to_string(),
                        path: "/echo".to_string(),
                        query: "a=1".to_string(),
                        headers: vec![("x-probe-key".to_string(), "yes".to_string())],
                        body: payload.clone(),
                        client_identity: None,
                    },
                )
            })
            .await
            .expect("the event loop runs")
            .expect("the request lowers");

        assert_eq!(lowered.method, "POST");
        assert_eq!(lowered.path, "/echo");
        assert_eq!(lowered.query, "a=1");
        assert_eq!(lowered.headers, vec![("x-probe-key".into(), "yes".into())]);
        // This test never hands the reader to a guest, and dropping a
        // `StreamReader` without closing it leaks its in-store transmit handle.
        lowered.body.close(&mut store).expect("close the body");
    }

    /// `drain_response` returns a host `Response` whose body is owned, so the
    /// value outlives the store that produced it.
    #[tokio::test]
    async fn the_drained_response_outlives_the_store() {
        let runtime = runtime();
        let mut store = Store::new(runtime.engine(), HostState::new(Arc::new(NullHost)));
        let response: Response = store
            .run_concurrent(async |accessor| {
                let body =
                    accessor.with(|mut access| StreamReader::new(&mut access, b"ok".to_vec()))?;
                let response = crate::ferris::framework::types::Response {
                    status: 200,
                    headers: vec![],
                    body,
                };
                drain_response(accessor, response, StreamLimits::default()).await
            })
            .await
            .expect("the event loop runs")
            .expect("the stream drains");
        drop(store);
        assert_eq!(response.body, b"ok");
    }
}
