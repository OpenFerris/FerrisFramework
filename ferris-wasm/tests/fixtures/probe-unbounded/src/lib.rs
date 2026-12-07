//! Probe guest for the unbounded-runtime test.
//!
//! The same component proves both halves of the new contract:
//!
//! * `/big/<mib>` allocates and touches that many MiB (default 128). The old
//!   64 MiB `StoreLimits` ceiling would trap before the first page; the
//!   unbounded runtime lets it run.
//! * `/spin/<ms>` busy-loops for that many milliseconds (default 11 000). The
//!   old 10 s HTTP epoch budget would interrupt it; the unbounded runtime does
//!   not.
//! * `/http-denied` calls `http::send` without the `http` capability and
//!   returns the typed refusal. Security is still enforced: only resources are
//!   unbounded, never capabilities.

wit_bindgen::generate!({
    world: "ferris-app",
    path: "../../../wit/ferris.wit",
});

// `response`/`text` (a 200 with a streamed body) and the stream mechanics.
include!("../../guest_support.rs");

struct ProbeUnbounded;

impl Guest for ProbeUnbounded {
    async fn describe() -> Result<ferris::framework::descriptor::Descriptor, Error> {
        Ok(ferris::framework::descriptor::Descriptor {
            capabilities: vec![ferris::framework::types::Capability::Routes],
            declarations: vec![
                ferris::framework::descriptor::Declaration::AuthMode(
                    ferris::framework::types::RouteAuth::None,
                ),
                ferris::framework::descriptor::Declaration::Route(
                    ferris::framework::descriptor_network::Route {
                        id: "probe".to_string(),
                        method: "*".to_string(),
                        path: "/probe".to_string(),
                        kind: ferris::framework::descriptor_network::RouteKind::Http,
                        auth: None,
                        body_limit: None,
                        tls_server: None,
                        listener: None,
                    },
                ),
                ferris::framework::descriptor::Declaration::Route(
                    ferris::framework::descriptor_network::Route {
                        id: "probe-stream".to_string(),
                        method: "GET".to_string(),
                        path: "/probe-stream".to_string(),
                        kind: ferris::framework::descriptor_network::RouteKind::Stream,
                        auth: None,
                        body_limit: None,
                        tls_server: None,
                        listener: None,
                    },
                ),
                ferris::framework::descriptor::Declaration::Method(
                    ferris::framework::descriptor_ui::Method {
                        name: "probe.echo".to_string(),
                        params: Vec::new(),
                        returns: "json".to_string(),
                        description: "Echo the probe marker".to_string(),
                        overrides: false,
                    },
                ),
            ],
            version: None,
        })
    }

    async fn handle_request(_route_id: String, req: Request) -> Result<Response, Error> {
        let Request {
            path, body: inbound, ..
        } = req;
        // Drain the inbound body before dispatching: the host keeps writing
        // the request stream until the guest reads it.
        let _ = inbound.collect().await;

        if path == "/ping" {
            return Ok(text("pong"));
        }
        if path == "/api/method/probe.echo" {
            return Ok(text(r#"{"ok":true}"#));
        }
        if path == "/whoami" {
            let user = ferris::framework::platform::current_user()
                .await
                .map_err(|error| Error::Internal(format!("current-user: {error}")))?;
            return Ok(text(user.name));
        }
        if path == "/trap" {
            core::arch::wasm32::unreachable();
        }

        if let Some(rest) = path.strip_prefix("/big") {
            let mib = rest
                .trim_start_matches('/')
                .parse::<usize>()
                .unwrap_or(128);
            let bytes = mib.saturating_mul(1024 * 1024);
            let mut buffer = vec![0u8; bytes];
            // Touch every page: `vec![0; n]` may be a lazy calloc and the old
            // cap was enforced on the first grow, so the write is the proof.
            let mut offset = 0;
            while offset < buffer.len() {
                buffer[offset] = (offset & 0xff) as u8;
                offset = offset.saturating_add(4096);
            }
            if let Some(last) = buffer.last_mut() {
                *last = 0xAA;
            }
            return Ok(text(format!("ok|{}", buffer.len())));
        }

        if let Some(rest) = path.strip_prefix("/spin") {
            let ms = rest.trim_start_matches('/').parse::<u64>().unwrap_or(11_000);
            let start = std::time::Instant::now();
            let mut ticks = 0u64;
            while (start.elapsed().as_millis() as u64) < ms {
                for _ in 0..100_000 {
                    ticks = ticks.wrapping_add(1);
                }
                std::hint::black_box(ticks);
            }
            return Ok(text(format!("spun|{ms}")));
        }

        if path == "/http-denied" {
            let request = ferris::framework::http::Request {
                method: "GET".to_string(),
                url: "http://127.0.0.1/".to_string(),
                headers: Vec::new(),
                body: None,
                timeout_ms: None,
                redirects: None,
                tls: None,
                policy: None,
            };
            let answer = match ferris::framework::http::send(request).await {
                Err(Error::PermissionDenied(_)) => "denied",
                Err(other) => return Ok(text(format!("other|{other}"))),
                Ok(_) => "allowed",
            };
            return Ok(text(answer));
        }

        Ok(text("unknown"))
    }

    async fn doctype_event(
        _event: String,
        _doctype: String,
        _name: String,
        _data: String,
    ) -> Result<(), Error> {
        Ok(())
    }

    async fn handle_stream(_stream_id: String, chunk: Vec<u8>) -> Result<Vec<u8>, Error> {
        Ok(chunk)
    }

    async fn handle_stream_event(
        _stream_id: String,
        _event: ferris::framework::types::StreamEvent,
    ) -> Result<(), Error> {
        Ok(())
    }

    async fn handle_datagram(
        _stream_id: String,
        data: Vec<u8>,
        _peer: String,
    ) -> Result<Vec<u8>, Error> {
        Ok(data)
    }

    async fn handle_job(_job_type: String, _payload: String) -> Result<String, Error> {
        Ok(String::new())
    }

    async fn ui_asset(_path: String) -> Result<Vec<u8>, Error> {
        Ok(Vec::new())
    }

    async fn ui_widget(
        _widget: String,
        _params: Vec<(String, String)>,
    ) -> Result<String, Error> {
        Ok(String::new())
    }
}

export!(ProbeUnbounded);
