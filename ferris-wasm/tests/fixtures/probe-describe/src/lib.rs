//! Probe guest for the describe-cache regression test.
//!
//! `describe()` counts its own invocations in a per-instance static and stages
//! one `DocType` through `schema.declare-doctype`; `handle-request` exposes the
//! counter at `/describe-count`. The host test drives several
//! `methods_for`/`describe_json_for` reads and asserts the guest was described
//! **once** and the declaration drained **once** (the second take is empty),
//! instead of re-describing on every call and accumulating a staged
//! declaration per call.

use std::sync::atomic::{AtomicU32, Ordering};

wit_bindgen::generate!({
    world: "ferris-app",
    path: "../../../wit/ferris.wit",
});

/// How many times the host entered `describe()` on this instance.
static DESCRIBES: AtomicU32 = AtomicU32::new(0);

/// The one `DocType` the app declares through the escape hatch.
const DEFINITION: &str = r#"{
    "name": "ProbeDescribe",
    "module": "probe",
    "fields": [
        {"fieldname": "title", "fieldtype": "Data", "label": "Title"}
    ]
}"#;

// `text` (a 200 with a streamed body) and the stream mechanics.
include!("../../guest_support.rs");

struct ProbeDescribe;

impl Guest for ProbeDescribe {
    async fn describe() -> Result<ferris::framework::descriptor::Descriptor, Error> {
        DESCRIBES.fetch_add(1, Ordering::SeqCst);
        ferris::framework::schema::declare_doctype(DEFINITION.to_string()).await?;
        Ok(ferris::framework::descriptor::Descriptor {
            capabilities: vec![
                ferris::framework::types::Capability::Routes,
                ferris::framework::types::Capability::Schema,
            ],
            declarations: vec![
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
                ferris::framework::descriptor::Declaration::Method(
                    ferris::framework::descriptor_ui::Method {
                        name: "probe.count".to_string(),
                        params: Vec::new(),
                        returns: "string".to_string(),
                        description: "The describe counter".to_string(),
                        overrides: false,
                    },
                ),
            ],
            version: None,
        })
    }

    async fn handle_request(_route_id: String, req: Request) -> Result<Response, Error> {
        // Drain the inbound body before dispatching: the host keeps writing
        // the request stream until the guest reads it, so a route that
        // ignores the body still has to consume it or the writer hangs.
        let Request {
            path,
            body: inbound,
            ..
        } = req;
        let _body = inbound.collect().await;
        match path.as_str() {
            "/ping" => Ok(text("pong")),
            "/describe-count" => Ok(text(DESCRIBES.load(Ordering::SeqCst).to_string())),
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

export!(ProbeDescribe);
