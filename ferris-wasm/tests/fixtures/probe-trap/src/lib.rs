//! Probe guest for the trap-recovery regression test: `/ping` answers `pong`
//! (a healthy instance), `/trap` executes the wasm `unreachable` instruction,
//! which poisons the host's `wasmtime::Store` — the exact failure class the
//! framework must recover from by publishing a fresh instance.
//!
//! Beyond the plain routes it declares everything trap recovery must restore,
//! so `tests/trap_recovery.rs` can prove the recovered instance is *described*
//! and not a primordial-only replacement:
//!
//! * a specific capability (`streams`) and one live stream (`probe-stream`)
//!   whose `streams::describe`/`read-state` must survive the trap;
//! * one pubsub `subscription` and one `secret` config key, reported by
//!   `/contract` (a fail-open recovery would let the guest publish to any
//!   channel and read/write the secret);
//! * a virtual `DocType` declared through `schema.declare-doctype` and served
//!   on the reserved `virtual-call` route, so the test can run an engine read
//!   after the trap.

wit_bindgen::generate!({
    world: "ferris-app",
    path: "../../../wit/ferris.wit",
});

// `response`/`text` (a 200 with a streamed body) and the stream mechanics.
include!("../../guest_support.rs");

/// The stream id the test registers on the host before trapping.
const STREAM: &str = "probe-stream";

/// The virtual `DocType` served through the reserved `virtual-call` route.
const VIRTUAL_DEFINITION: &str = r#"{
    "name": "ProbeTrapVirtual",
    "module": "probe",
    "is_virtual": true,
    "fields": [
        {"fieldname": "title", "fieldtype": "Data", "label": "Title"}
    ]
}"#;

/// Whether `publish` was refused for the *declaration*, not for the missing
/// realtime backend (which is an internal error in this test host).
async fn publish_denied(channel: &str) -> bool {
    matches!(
        ferris::framework::events::publish(
            channel.to_string(),
            "probe.tick".to_string(),
            "{}".to_string()
        )
        .await,
        Err(ferris::framework::types::Error::PermissionDenied(_))
    )
}

/// What the recovered instance still enforces.
///
/// * `streams`: the declaration survived (grants);
/// * `publish-declared` / `publish-undeclared`: the subscription set is
///   enforced, and an undeclared channel is refused;
/// * `secret-denied`: the secret config key cannot be written or read by the
///   guest. A recovery that reset the set would allow both.
async fn contract() -> String {
    let streams = ferris::framework::platform::grants()
        .await
        .is_ok_and(|grant| {
            grant.capabilities.iter().any(|capability| {
                matches!(capability, ferris::framework::types::Capability::Streams)
            })
        });
    let declared_denied = publish_denied("probe:events").await;
    let undeclared_denied = publish_denied("other:events").await;
    let secret_write_denied = matches!(
        ferris::framework::config::set("probe.token".to_string(), "leaked".to_string()).await,
        Err(ferris::framework::types::Error::PermissionDenied(_))
    );
    let secret_read_denied = matches!(
        ferris::framework::config::get("probe.token".to_string()).await,
        Err(ferris::framework::types::Error::PermissionDenied(_))
    );
    format!(
        "streams={streams};declared-denied={declared_denied};undeclared-denied={undeclared_denied};secret-denied={}",
        secret_write_denied && secret_read_denied
    )
}

/// The stream metadata and carry-over buffer as the guest sees them.
async fn stream_answer() -> String {
    let transport = ferris::framework::streams::describe(STREAM.to_string())
        .await
        .map_or_else(|_| "missing".to_string(), |info| info.transport);
    let buffer = ferris::framework::streams::read_state(STREAM.to_string())
        .await
        .map(|bytes| String::from_utf8_lossy(&bytes).into_owned())
        .unwrap_or_else(|_| "missing".to_string());
    format!("{transport}|{buffer}")
}

struct ProbeTrap;

impl Guest for ProbeTrap {
    async fn describe() -> Result<ferris::framework::descriptor::Descriptor, Error> {
        // The descriptor subset has no `is-virtual` flag, so the virtual
        // DocType takes the `declare-doctype` escape hatch and is drained by
        // the same `describe()` call.
        ferris::framework::schema::declare_doctype(VIRTUAL_DEFINITION.to_string()).await?;
        Ok(ferris::framework::descriptor::Descriptor {
            capabilities: vec![
                ferris::framework::types::Capability::Routes,
                ferris::framework::types::Capability::Schema,
                // A specific capability: a recovered instance that lost its
                // grant answers `platform.grants` without it and refuses
                // every stream import.
                ferris::framework::types::Capability::Streams,
            ],
            declarations: vec![
                // The route declares no `auth`; the app default is what makes
                // it public.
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
                // Pubsub enforcement: only this channel is publishable.
                ferris::framework::descriptor::Declaration::Subscription(
                    "probe:events".to_string(),
                ),
                // Operator-owned material: the guest must never read or write
                // it. A recovery that reset the set would hand it over.
                ferris::framework::descriptor::Declaration::Config(
                    ferris::framework::descriptor_ui::ConfigItem {
                        key: "probe.token".to_string(),
                        label: Some("Probe token".to_string()),
                        value_type: "secret".to_string(),
                        required: false,
                        default: None,
                        description: None,
                    },
                ),
            ],
            version: None,
        })
    }

    async fn handle_request(route_id: String, req: Request) -> Result<Response, Error> {
        let Request {
            method,
            path,
            query,
            headers,
            body: inbound,
            client_identity: _,
        } = req;
        // Drain the inbound body before dispatching: the host keeps writing
        // the request stream until the guest reads it, so a route that
        // ignores the body still has to consume it or the writer hangs.
        let body = inbound.collect().await;
        // The host's reserved provider route for the declared virtual DocType.
        if route_id == "virtual-call" {
            let envelope = String::from_utf8_lossy(&body);
            if envelope.contains("\"op\":\"count\"") {
                return Ok(text("1"));
            }
            if envelope.contains("\"op\":\"list\"") {
                return Ok(text(r#"[{"name":"trap-1","title":"survived"}]"#));
            }
            return Ok(text(r#"{"name":"trap-1","title":"survived"}"#));
        }
        match path.as_str() {
            "/ping" => Ok(text("pong")),
            "/contract" => Ok(text(contract().await)),
            "/stream" => Ok(text(stream_answer().await)),
            // Leave a carry-over buffer the recovered instance must inherit.
            "/set-buffer" => {
                ferris::framework::streams::write_state(
                    STREAM.to_string(),
                    b"partial-frame".to_vec(),
                )
                .await
                .map_err(|error| Error::Internal(format!("write-state: {error}")))?;
                Ok(text("ok"))
            }
            // Unlike a returned `Error::Internal`, this raises a real wasm
            // trap (`unreachable` instruction): the host observes a
            // `wasmtime::Error` and the instance can never be entered again.
            "/trap" => core::arch::wasm32::unreachable(),
            "/echo" => {
                let header = headers
                    .iter()
                    .find(|(name, _)| name == "x-probe-key")
                    .map(|(_, value)| value.clone())
                    .unwrap_or_else(|| "-".to_string());
                let mut reply = format!("{method}|{query}|{header}|").into_bytes();
                reply.extend(body);
                Ok(response(
                    200,
                    vec![("x-probe".to_string(), "echo".to_string())],
                    reply,
                ))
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
export!(ProbeTrap);
