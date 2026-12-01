//! Probe guest for the WASIp3 selective linker.
//!
//! Built for `wasm32-wasip3`, it imports exactly the three WASI 0.3 surfaces
//! the p3 linker must cover — filesystem (`std::fs`), clocks (`SystemTime`) and
//! random (`uuid`) — and **no** `wasi:sockets`. `tests/p3_wasi.rs` uses it to
//! prove that instantiation succeeds with a mounted world, reads `/world`, and
//! is refused (fail-closed) when the linker is built without the filesystem
//! shape.
//!
//! No `async: true` in `generate!`: the nine exports are `async func` in the
//! WIT (0.4.0), so wit-bindgen already emits `async fn`. Passing `async: true`
//! would force imports *and* exports async and destroy the WIT-driven lift.

wit_bindgen::generate!({
    world: "ferris-app",
    path: "../../../wit/ferris.wit",
});

struct Probe;

// `response`/`text` (a 200 with a streamed body) and the stream mechanics.
include!("../../guest_support.rs");

/// The typed descriptor: one catch-all route, an explicit public `auth-mode`
/// and the filesystem capability the probe exercises.
impl Guest for Probe {
    async fn describe() -> Result<ferris::framework::descriptor::Descriptor, Error> {
        Ok(ferris::framework::descriptor::Descriptor {
            capabilities: vec![
                ferris::framework::types::Capability::Routes,
                ferris::framework::types::Capability::Filesystem,
            ],
            declarations: vec![
                ferris::framework::descriptor::Declaration::AuthMode(
                    ferris::framework::types::RouteAuth::None,
                ),
                ferris::framework::descriptor::Declaration::Route(
                    ferris::framework::descriptor_network::Route {
                        id: "probe-p3".to_string(),
                        method: "*".to_string(),
                        path: "/".to_string(),
                        kind: ferris::framework::descriptor_network::RouteKind::Http,
                        auth: None,
                        body_limit: None,
                        tls_server: None,
                        listener: None,
                    },
                ),
            ],
            version: None,
        })
    }

    async fn handle_request(_route_id: String, req: Request) -> Result<Response, Error> {
        let Request {
            path,
            body: inbound,
            ..
        } = req;
        // Drain the inbound body before dispatching: the host keeps writing
        // the request stream until the guest reads it, so a route that
        // ignores the body still has to consume it or the writer hangs.
        let _body = inbound.collect().await;
        match path.as_str() {
            // Read the file the host preopened at `/world`, then prove the
            // clock and random imports are live. The async lift is what allows
            // a p3 filesystem call at all.
            "/read" => {
                let world = std::fs::read_to_string("/world/hello.txt")
                    .map_err(|e| Error::NotFound(e.to_string()))?;
                let now = std::time::SystemTime::now()
                    .duration_since(std::time::UNIX_EPOCH)
                    .map_err(|e| Error::Internal(e.to_string()))?;
                let id = uuid::Uuid::new_v4();
                Ok(text(format!("{world}|{}|{id}", now.as_nanos())))
            }
            _ => Err(Error::NotFound(format!("unknown route: {path}"))),
        }
    }

    async fn doctype_event(
        _event: String,
        _doctype: String,
        _name: String,
        _data: String,
    ) -> Result<(), Error> {
        Ok(())
    }

    async fn ui_asset(_path: String) -> Result<Vec<u8>, Error> {
        Err(Error::NotFound("no assets".to_string()))
    }

    async fn ui_widget(_widget: String, _params: Vec<(String, String)>) -> Result<String, Error> {
        Err(Error::NotFound("no widget".to_string()))
    }

    async fn handle_stream(_stream_id: String, _chunk: Vec<u8>) -> Result<Vec<u8>, Error> {
        Ok(Vec::new())
    }

    async fn handle_stream_event(_stream_id: String, _event: StreamEvent) -> Result<(), Error> {
        Ok(())
    }

    /// The world exports a datagram entry point; this probe opens no datagram
    /// socket, so it drops whatever arrives.
    async fn handle_datagram(
        _stream_id: String,
        _data: Vec<u8>,
        _peer: String,
    ) -> Result<Vec<u8>, Error> {
        Ok(Vec::new())
    }

    async fn handle_job(_job_type: String, _payload: String) -> Result<String, Error> {
        Ok(String::new())
    }
}

// Generate the component exports (trampolines + ABI).
export!(Probe);
