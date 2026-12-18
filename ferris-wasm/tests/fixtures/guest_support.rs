// Guest-side mechanics shared by the fixture crates.
//
// Included with `include!("../../guest_support.rs")` from each fixture's
// `src/lib.rs`, after `wit_bindgen::generate!`. It is not a crate, not a
// workspace member and has no dependency of its own: every fixture stays a
// self-contained guest crate.
//
// The mechanics are the same in the `ferris new` template: an app cannot write
// a stream and then return it. `write_all` only completes when the host reads
// the other end, and the host cannot read before the export returns, so
// buffering first deadlocks at any size. The writer therefore lives in a
// spawned child task and the reader is returned immediately.
//
// `wit_stream` is the module `generate!` emits at the crate root; this file is
// textually included there.

// A response whose body is a `stream<u8>`. The child task writes every byte
// and then drops the writer, which closes the stream. A short `write_all`
// means the host closed the reader early; that is a valid cancellation, not an
// error, so the leftover is discarded.
#[allow(dead_code)]
fn response(status: u16, headers: Vec<(String, String)>, body: Vec<u8>) -> Response {
    let (mut writer, reader) = wit_stream::new::<u8>();
    wit_bindgen::spawn_local(async move {
        let _leftover = writer.write_all(body).await;
        drop(writer);
    });
    Response {
        status,
        headers,
        body: reader,
    }
}

// A 200 text reply; the host supplies `content-type: text/plain` when the
// response sets none.
#[allow(dead_code)]
fn text(body: impl Into<String>) -> Response {
    response(200, Vec::new(), body.into().into_bytes())
}
