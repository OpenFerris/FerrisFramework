//! Probe guest for the selective-WASI linker test: exercises the interfaces
//! a `wasm32-wasip2` std uses **on demand** — `std::time::SystemTime` and
//! `chrono` (wasi:clocks/wall-clock), `uuid::Uuid::new_v4` (wasi:random via
//! getrandom), `std::env::var` and a stdin read (wasi:cli/{environment,stdin}
//! stay linked but the host context hands them empty/closed) — so the host
//! test can prove both halves: what must keep working, and what must leak
//! nothing.
//!
//! It also carries the typed HTTP contract: `/echo` reflects
//! method/query/headers/body bytes back verbatim and `/teapot` answers 418 with
//! its own headers, so the host tests can prove the full request crosses and the
//! full response passes back. The descriptor also declares capabilities, routes
//! and the `handle-stream-event` lifecycle export.

wit_bindgen::generate!({
    world: "ferris-app",
    path: "../../../wit/ferris.wit",
});

// `response`/`text` (a 200 with a streamed body) and the stream mechanics.
include!("../../guest_support.rs");

/// `locale|timezone|request-id|credential-seen` for the current call, read
/// from `platform.context`. The last field proves the host never forwards
/// cookies or `authorization` on the `/api/method` path.
async fn context_answer(headers: &[(String, String)]) -> String {
    match ferris::framework::platform::context().await {
        Ok(context) => {
            let credential = headers.iter().any(|(name, _)| {
                name.eq_ignore_ascii_case("cookie") || name.eq_ignore_ascii_case("authorization")
            });
            format!(
                "{}|{}|{}|{credential}",
                context.locale,
                context.timezone,
                context.request_id.unwrap_or_else(|| "-".to_string()),
            )
        }
        Err(_) => "error|error|-|false".to_string(),
    }
}

/// Sleep for `ms` milliseconds in short slices.
///
/// The loop is the point: wasmtime's epoch check runs at guest loop
/// back-edges, so one long `sleep` would only observe an expired deadline when
/// it woke up. Sleeping in 1 ms slices lets the interrupt land near the budget,
/// which is what the host budget tests measure.
fn sleep_ms(ms: u64) {
    let start = std::time::Instant::now();
    let target = std::time::Duration::from_millis(ms);
    while start.elapsed() < target {
        std::thread::sleep(std::time::Duration::from_millis(1));
    }
}

/// A JSON string literal for `value` (quotes and backslashes escaped).
fn json_string(value: &str) -> String {
    let mut out = String::with_capacity(value.len() + 2);
    out.push('"');
    for c in value.chars() {
        match c {
            '"' => out.push_str("\\\""),
            '\\' => out.push_str("\\\\"),
            _ => out.push(c),
        }
    }
    out.push('"');
    out
}

struct Probe;

/// The typed descriptor: capabilities, an explicit public `auth-mode`, one
/// catch-all route and the one API method, with no doctypes, themes,
/// workspaces or other UI declarations (an absent kind is an empty section).
///
/// `routes` is what makes `handle-request` reachable at all ("empty:
/// `handle-request` is never called"), so the probe claims the whole namespace
/// with a single prefix route. `docstore-write` covers the `/write-eq` route
/// below: declaring a capability is a request the operator may refuse, and the
/// host then answers `permission-denied` instead of silently narrowing.
impl Guest for Probe {
    async fn describe() -> Result<ferris::framework::descriptor::Descriptor, Error> {
        // A small fixed cost so the budget test can prove `describe` uses its
        // own deadline: 5 ms passes the default 30 s budget and exceeds a
        // deliberately tiny test budget.
        sleep_ms(5);
        Ok(ferris::framework::descriptor::Descriptor {
            capabilities: vec![
                ferris::framework::types::Capability::Routes,
                ferris::framework::types::Capability::DocstoreWrite,
                // The network probe: the server's integration tests drive the
                // host-owned sockets, so the fixture declares the surfaces it
                // exercises (declaration is the grant in this model).
                ferris::framework::types::Capability::Streams,
                ferris::framework::types::Capability::StreamsListen,
                ferris::framework::types::Capability::TlsClient,
                ferris::framework::types::Capability::TlsServer,
                ferris::framework::types::Capability::Udp,
                ferris::framework::types::Capability::RawSockets,
                ferris::framework::types::Capability::DnsServer,
                ferris::framework::types::Capability::Process,
                // The stream tests connect to loopback peers with
                // `allow_private`; the policy only honours that bit with this
                // grant (WASM-006).
                ferris::framework::types::Capability::HttpUnrestricted,
            ],
            declarations: vec![
                // Every route below declares no `auth`, so the app default is
                // what makes the probe public (the wire default is `session`).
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
                // One method, so a host test can drive
                // `/api/method/probe.context` end to end: the guest answers
                // with its `platform.context`.
                ferris::framework::descriptor::Declaration::Method(
                    ferris::framework::descriptor_ui::Method {
                        name: "probe.context".to_string(),
                        params: Vec::new(),
                        returns: "string".to_string(),
                        description: "Echoes the platform context of the call".to_string(),
                        overrides: false,
                    },
                ),
            ],
            version: None,
        })
    }

    /// The host dispatches with the id of the route it matched. The probe
    /// declares one catch-all route and parses the path itself: the host
    /// matches the prefix, the guest owns the rest. The id is deliberately not validated: the host also dispatches an
    /// app-wide request under its own reserved id, and a fixture that rejected
    /// anything but its declared id would fail that path for no reason.
    async fn handle_request(_route_id: String, req: Request) -> Result<Response, Error> {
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
        // Budget probe: `/sleep/<ms>` burns the guest for a known wall time so
        // the host can prove each export's epoch deadline independently.
        if let Some(ms) = path.strip_prefix("/sleep/") {
            let ms = ms
                .parse::<u64>()
                .map_err(|error| Error::ValidationFailed(format!("bad sleep: {error}")))?;
            sleep_ms(ms);
            return Ok(text(format!("slept|{ms}")));
        }
        match path.as_str() {
            "/time" => {
                let unix_ms = std::time::SystemTime::now()
                    .duration_since(std::time::UNIX_EPOCH)
                    .map_err(|e| Error::Internal(e.to_string()))?
                    .as_millis();
                let chrono_ms = chrono::Utc::now().timestamp_millis();
                Ok(text(format!("{unix_ms}|{chrono_ms}")))
            }
            "/rand" => Ok(text(uuid::Uuid::new_v4().to_string())),
            // PATH exists in every sane host env: a non-empty answer means the
            // host called `inherit_env`.
            "/env" => Ok(text(std::env::var("PATH").unwrap_or_default())),
            // Closed stdin must yield immediate EOF (""), not host input.
            "/stdin" => {
                use std::io::Read;
                let mut buf = String::new();
                std::io::stdin()
                    .read_to_string(&mut buf)
                    .map_err(|e| Error::Internal(e.to_string()))?;
                Ok(text(buf))
            }
            // Typed request in, typed response out: `METHOD|QUERY|header|`
            // followed by the raw body bytes (binary-safe both ways).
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
            // H7 proof: the guest performs the exact host-side write the
            // SolmecBOX hot path does (a `data.write` on its own doctype) and
            // reports the outcome, so the host test can prove a
            // certificate-authenticated, session-less request is authorised
            // under certificate service mode and denied without it.
            //
            // A no-events write is a *disposition*: `silent` persists and
            // stamps the row but re-enters none of the app's own handlers,
            // which is what a guest call the host cannot re-enter needs.
            "/write-eq" => {
                let payload = r#"{"name":"H7-1","probe":"ok"}"#;
                let write = ferris::framework::data::WriteOp {
                    kind: ferris::framework::data::OpKind::Upsert,
                    doctype: "Equipo".to_string(),
                    name: None,
                    ref_: None,
                    data: Some(payload.to_string()),
                    expected_version: None,
                    disposition: ferris::framework::data::WriteDisposition::Silent,
                };
                match ferris::framework::data::write(write).await {
                    Ok(Some(doc)) => Ok(text(format!("ok|{}", doc.name))),
                    Ok(None) => Err(Error::Internal("upsert returned no document".to_string())),
                    Err(e) => Ok(response(
                        403,
                        vec![("content-type".to_string(), "text/plain".to_string())],
                        format!("denied|{e}").into_bytes(),
                    )),
                }
            }
            // Lifecycle hooks: the host sends `POST /app-install`,
            // `/app-migrate` or `/app-uninstall` with the app and versions. The
            // echo proves the reserved id and the body crossed; the `fail`
            // marker lets a host test pin that a non-2xx answer is propagated.
            "/app-install" | "/app-migrate" | "/app-uninstall" => {
                let body = String::from_utf8_lossy(&body).into_owned();
                // Budget probe: a lifecycle hook declared for
                // `slow-lifecycle` burns 200 ms, so the host can prove the
                // lifecycle budget is independent from the HTTP one.
                if body.contains("\"app\":\"slow-lifecycle\"") {
                    sleep_ms(200);
                }
                // The lifecycle identity probe: an install hook runs as the
                // site operator, so a real DocType write must be authorized.
                if path == "/app-install" && body.contains("\"app\":\"probe-write\"") {
                    let write = ferris::framework::data::WriteOp {
                        kind: ferris::framework::data::OpKind::Upsert,
                        doctype: "Equipo".to_string(),
                        name: None,
                        ref_: None,
                        data: Some(r#"{"name":"LIFECYCLE-1","probe":"install"}"#.to_string()),
                        expected_version: None,
                        disposition: ferris::framework::data::WriteDisposition::Silent,
                    };
                    return match ferris::framework::data::write(write).await {
                        Ok(Some(doc)) => Ok(text(format!("wrote|{}", doc.name))),
                        Ok(None) => {
                            Err(Error::Internal("upsert returned no document".to_string()))
                        }
                        Err(error) => Ok(response(
                            403,
                            vec![( "content-type".to_string(), "text/plain".to_string())],
                            format!("denied|{error}").into_bytes(),
                        )),
                    };
                }
                if path == "/app-migrate" && body.contains("\"from_version\":\"fail\"") {
                    return Ok(response(
                        500,
                        vec![(
                            "content-type".to_string(),
                            "text/plain; charset=utf-8".to_string(),
                        )],
                        b"migration failed".to_vec(),
                    ));
                }
                Ok(text(format!("{path}|{body}")))
            }
            // The request's `platform.context`: locale, timezone, correlation
            // id and whether a credential header ever crossed. `/context` is
            // the host-level probe; `/api/method/probe.context` is the same
            // answer for the synthetic `/api/method` forward, wrapped as a JSON
            // string because the RPC path hands the reply back as a `Value`.
            "/context" => Ok(text(context_answer(&headers).await)),
            "/api/method/probe.context" => Ok(text(json_string(&context_answer(&headers).await))),
            // A status and headers of the guest's own choosing.
            "/teapot" => Ok(response(
                418,
                vec![(
                    "content-type".to_string(),
                    "text/teapot; charset=utf-8".to_string(),
                )],
                b"short and stout".to_vec(),
            )),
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

    /// One asset route is a probe: `current-user` answers the id of the
    /// ambient identity the host bound for *this* call. The identity-scope
    /// regression test drives it after a `doctype-event` bound a user, to prove
    /// the next export starts anonymous (R2).
    async fn ui_asset(path: String) -> Result<Vec<u8>, Error> {
        if path == "current-user" {
            return match ferris::framework::platform::current_user().await {
                Ok(user) => Ok(user.name.into_bytes()),
                Err(error) => Err(error),
            };
        }
        Err(Error::NotFound("no assets".to_string()))
    }

    async fn ui_widget(_widget: String, _params: Vec<(String, String)>) -> Result<String, Error> {
        Err(Error::NotFound("no widget".to_string()))
    }

    /// Echo the chunk back so a host test can prove the whole loop: peer frame →
    /// `handle-stream` → the bytes the host relays to the peer. The guest keeps
    /// no per-connection state, which is enough to tell "the frame crossed" from
    /// "the host dropped it".
    async fn handle_stream(_stream_id: String, chunk: Vec<u8>) -> Result<Vec<u8>, Error> {
        Ok(chunk)
    }

    /// Chunks are data only; open/close/error arrive here. The probe
    /// has no per-connection state, so it only proves the export is dispatched.
    async fn handle_stream_event(_stream_id: String, _event: StreamEvent) -> Result<(), Error> {
        Ok(())
    }

    /// Echo the datagram back, like `handle_stream`, so a host test that opens
    /// a UDP or raw socket can prove the datagram crossed the boundary. The
    /// probe declares no datagram capability, so this is only reachable when
    /// the host itself calls the export.
    async fn handle_datagram(
        _stream_id: String,
        data: Vec<u8>,
        _peer: String,
    ) -> Result<Vec<u8>, Error> {
        Ok(data)
    }

    /// Echo the job back so the host test can prove both the `job-type` and the
    /// JSON `payload` crossed the boundary intact. Two job types are identity
    /// probes: `current-user` answers the ambient principal and `write-equipo`
    /// performs a real `data.write`, so a host test can prove a job acts as the
    /// user (or service principal) the job row names, not as an arbitrary
    /// payload field.
    async fn handle_job(job_type: String, payload: String) -> Result<String, Error> {
        match job_type.as_str() {
            // Budget probe: the payload is the millisecond count.
            "sleep" => {
                let ms = payload
                    .trim()
                    .trim_matches('"')
                    .parse::<u64>()
                    .map_err(|error| Error::ValidationFailed(format!("bad sleep: {error}")))?;
                sleep_ms(ms);
                Ok(format!("slept|{ms}"))
            }
            "current-user" => match ferris::framework::platform::current_user().await {
                Ok(user) => Ok(format!("{}|{}", user.name, user.roles.join(","))),
                Err(error) => Err(error),
            },
            // The execution-context probe: `site|locale|timezone|request-id|job-id`.
            // A job has no request, so the fourth field is `-` and the fifth is
            // the claimed job's id.
            "context" => match ferris::framework::platform::context().await {
                Ok(context) => Ok(format!(
                    "{}|{}|{}|{}|{}",
                    context.site,
                    context.locale,
                    context.timezone,
                    context.request_id.unwrap_or_else(|| "-".to_string()),
                    context.job_id.unwrap_or_else(|| "-".to_string()),
                )),
                Err(error) => Err(error),
            },
            "write-equipo" => {
                let write = ferris::framework::data::WriteOp {
                    kind: ferris::framework::data::OpKind::Upsert,
                    doctype: "Equipo".to_string(),
                    name: None,
                    ref_: None,
                    data: Some(r#"{"name":"JOB-1","probe":"job"}"#.to_string()),
                    expected_version: None,
                    disposition: ferris::framework::data::WriteDisposition::Silent,
                };
                match ferris::framework::data::write(write).await {
                    Ok(Some(doc)) => Ok(format!("ok|{}", doc.name)),
                    Ok(None) => Err(Error::Internal("upsert returned no document".to_string())),
                    Err(error) => Err(error),
                }
            }
            _ => Ok(format!("{job_type}|{payload}")),
        }
    }
}

// Generate the component exports (trampolines + ABI).
export!(Probe);
