//! Probe guest for the world mount: it reaches `std::fs`, so it imports
//! `wasi:filesystem/types`. Without the `filesystem` grant the selective linker
//! registers no filesystem at all and instantiation fails with a clear
//! missing-linker error; with the grant the host mounts the app's world at
//! `/world` and every path is confined to it.

wit_bindgen::generate!({
    world: "ferris-app",
    path: "../../../wit/ferris.wit",
});

struct Probe;

// `response`/`text` (a 200 with a streamed body) and the stream mechanics.
include!("../../guest_support.rs");

/// The typed descriptor: one catch-all route, an explicit public `auth-mode`
/// and no other declarations (each absent kind is an empty section). The
/// contract requires the capability request and the mounted routes; nothing
/// here reaches a host service.
impl Guest for Probe {
    async fn describe() -> Result<ferris::framework::descriptor::Descriptor, Error> {
        Ok(ferris::framework::descriptor::Descriptor {
            capabilities: vec![
                ferris::framework::types::Capability::Routes,
                ferris::framework::types::Capability::Filesystem,
            ],
            declarations: vec![
                // The route declares no `auth`; the app default is what makes
                // it public on the wire.
                ferris::framework::descriptor::Declaration::AuthMode(
                    ferris::framework::types::RouteAuth::None,
                ),
                ferris::framework::descriptor::Declaration::Route(
                    ferris::framework::descriptor_network::Route {
                        id: "probe".to_string(),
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
            // An absolute host path: the preopen is the only filesystem, so
            // this must never resolve.
            "/fs" => std::fs::read_to_string("/definitely/not/here")
                .map_err(|e| Error::NotFound(e.to_string()))
                .map(text),
            // Relative to the initial cwd (`/world`): writes, reads back and
            // reports the size. The file stays for the host-side assertion.
            "/write" => {
                let path = std::path::Path::new("/world/data/probe.txt");
                std::fs::write(path, b"inside the world")
                    .map_err(|e| Error::Internal(e.to_string()))?;
                let bytes = std::fs::read(path).map_err(|e| Error::Internal(e.to_string()))?;
                Ok(text(format!("{}", bytes.len())))
            }
            // `..` from the world root must be refused by the runtime.
            "/escape" => match std::fs::read_to_string("../outside.txt") {
                Ok(content) => Ok(text(format!("ESCAPED:{content}"))),
                Err(e) => Ok(text(format!("refused:{e}"))),
            },
            // A sibling app's world: also unreachable.
            "/sibling" => match std::fs::read_to_string("/world/../other/secrets/key") {
                Ok(content) => Ok(text(format!("ESCAPED:{content}"))),
                Err(e) => Ok(text(format!("refused:{e}"))),
            },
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
