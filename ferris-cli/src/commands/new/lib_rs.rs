//! The guest `src/lib.rs` the scaffold writes.

use anyhow::Result;
use std::fs;
use std::path::Path;

/// Guest implementation of the `ferris-app` world.
///
/// The `generate!` macro emits the component glue plus the guest-side bindings
/// for the focused framework interfaces (`descriptor`, `data`, `http`,
/// `streams`, `events`, `platform`, `jobs`, …). The nine exported functions
/// below are what the host calls. This scaffold implements all of them, but it
/// only *demonstrates* the four surfaces a new app almost always needs: a
/// DocType, an HTTP route, an API method and a background job. The rest are
/// honest stubs, so the first `cargo check` is warning-free.
///
/// Since contract 0.5.0 every export is `async func`, so the generated `Guest`
/// trait declares the nine as `async fn` and this impl must match. The imports
/// stay synchronous: nothing in the bodies is awaited, and `generate!` takes no
/// `async:` option — the WIT drives the lift kind.
// One large scaffold template by design: readability of the rendered crate
// beats the arbitrary line budget of a code generator.
#[allow(clippy::too_many_lines)]
pub(super) fn render_lib_rs(name: &str) -> String {
    format!(
        r##"//! {name} — Ferris app component.
//!
//! Pure compute: documents, the current user, schedules, events, the app's
//! own world and every network operation come from the host through the
//! focused interfaces of `wit/ferris.wit`. The app never touches the database
//! or a socket directly.
//!
//! `describe()` returns the typed descriptor: the capabilities the app asks
//! for plus one flat `declarations` list. The host projects that list by kind
//! (routes, DocTypes, workspaces, methods, locales, subscriptions, …), so a
//! thing that is not declared does not exist. The primordial capabilities
//! (routes, the document store, config, schema, scheduler, notifications,
//! pubsub, filesystem) are always granted; the specific ones (streams, UDP,
//! TLS, process, …) are granted by declaring them. A call outside the
//! resulting set fails with `permission-denied`.

wit_bindgen::generate!({{
    world: "ferris-app",
    path: "wit/ferris.wit",
}});

// Focused imports. `Request`, `Response`, `StreamEvent`, `Error` and
// `Descriptor` are re-exported at the crate root by the world's `use`
// clauses. The contract also offers `http` (outbound), `datagrams`, `dns`,
// `config`, `cache`, `pki` and `process`; import one of those only when the
// app calls it.
use ferris::framework::{{
    data, descriptor, descriptor_data, descriptor_network, descriptor_ui, events, jobs, platform,
    streams, types,
}};

/// A plain 200 reply; the host defaults `content-type` to
/// `text/plain; charset=utf-8` when the response sets none.
fn text(body: impl Into<String>) -> Response {{
    Response {{
        status: 200,
        headers: Vec::new(),
        body: body.into().into_bytes(),
    }}
}}

/// An empty query: every row, no filter, no order.
fn all() -> data::Query {{
    data::Query {{
        filters: Vec::new(),
        or_groups: None,
        search: None,
        order_by: Vec::new(),
        limit: None,
        offset: None,
        fields: None,
    }}
}}

struct MyComponent;

impl Guest for MyComponent {{
    /// The typed descriptor. `declarations` is a flat list, not one field per
    /// kind: each entry is a `Declaration::{{Route, Doctype, Method, …}}` and
    /// the host builds its registries by matching on the variant. An absent
    /// kind is an empty section, never a filled-in default.
    async fn describe() -> Result<descriptor::Descriptor, Error> {{
        Ok(descriptor::Descriptor {{
            capabilities: vec![
                types::Capability::Routes,
                types::Capability::DocstoreRead,
                types::Capability::DocstoreWrite,
                // Cron schedules and one-shot jobs (see `doctype_event`).
                types::Capability::Scheduler,
                // `events::publish` / `events::notify`.
                types::Capability::Pubsub,
                types::Capability::Notifications,
            ],
            declarations: vec![
                // The default for routes that declare none of their own.
                // `None` makes this app's routes public; `Session` has the
                // host answer 401 before dispatch and bind the caller.
                descriptor::Declaration::AuthMode(types::RouteAuth::None),
                // A prefix route: the host matches `/apps/{name}` and passes
                // the matched id to `handle_request`. The guest parses the
                // rest of `request.path` itself.
                descriptor::Declaration::Route(descriptor_network::Route {{
                    id: "app".to_string(),
                    method: "*".to_string(),
                    path: "/apps/{name}".to_string(),
                    kind: descriptor_network::RouteKind::Http,
                    auth: None,
                    body_limit: None,
                    tls_server: None,
                    listener: None,
                }}),
                // The app's DocType. Bare field names have their fieldtype
                // inferred from the site's schema; use `Field::Config` for
                // label/fieldtype/options. The host creates `tabTask` and
                // exposes the generic list and form.
                descriptor::Declaration::Doctype(descriptor_data::Doctype {{
                    name: "Task".to_string(),
                    is_submittable: false,
                    is_single: false,
                    allow_submit: false,
                    allow_cancel: false,
                    allow_amend: false,
                    allow_delete: true,
                    allow_copy: true,
                    allow_print: true,
                    allow_rename: true,
                    in_calendar: false,
                    in_kanban: false,
                    in_gantt: false,
                    in_tree_view: false,
                    in_report_view: false,
                    view: descriptor_ui::DocView::Form,
                    fields: vec![
                        descriptor_data::Field::Name("subject".to_string()),
                        descriptor_data::Field::Name("status".to_string()),
                        descriptor_data::Field::Name("due_date".to_string()),
                    ],
                    indexes: Vec::new(),
                    list_default_order: Some("due_date asc".to_string()),
                }}),
                // An API method at `/api/method/{name}.ping`. It reaches
                // `handle_request` with the reserved route id
                // `method:{name}.ping`.
                descriptor::Declaration::Method(descriptor_ui::Method {{
                    name: "{name}.ping".to_string(),
                    params: Vec::new(),
                    returns: "string".to_string(),
                    description: "Health check".to_string(),
                    overrides: false,
                }}),
                // Folder + workspace make the app visible in the Desk. A
                // DocType alone is reachable by URL but has no sidebar entry.
                descriptor::Declaration::Folder(descriptor_ui::Folder {{
                    name: "apps".to_string(),
                    label: "Apps".to_string(),
                    icon: Some("package".to_string()),
                }}),
                descriptor::Declaration::Workspace(descriptor_ui::Workspace {{
                    name: "{name}".to_string(),
                    label: "{name}".to_string(),
                    module: "{name}".to_string(),
                    icon: Some("package".to_string()),
                    folder: Some("apps".to_string()),
                    items: vec![descriptor_ui::WorkspaceItem {{
                        id: 1,
                        parent: None,
                        label: "Task".to_string(),
                        icon: Some("check".to_string()),
                        doctype: Some("Task".to_string()),
                        route: None,
                        href: None,
                        open_in_new_tab: false,
                    }}],
                }}),
                // The catalogue `locales/en.toml` ships alongside
                // `plugin.toml`; the installer refuses a mismatch.
                descriptor::Declaration::Locale("en".to_string()),
                // A pubsub channel must be declared before `events::publish`
                // accepts it. The declaration is the enforcement.
                descriptor::Declaration::Subscription("app:announcements".to_string()),
                // Optional: replace the Task form with an app custom element.
                // Ship the element through an `Asset` declaration and
                // `ui_asset`, then uncomment:
                // descriptor::Declaration::FormView(descriptor_ui::FormView {{
                //     doctype: Some("Task".to_string()),
                //     component: "task-form".to_string(),
                //     label: Some("Task".to_string()),
                //     props: Vec::new(),
                //     requires: None,
                // }}),
            ],
            version: None,
        }})
    }}

    /// Dispatch one inbound HTTP request. `route_id` is the id the host
    /// matched (`method:<name>` for a declared API method), so one export
    /// serves every endpoint. `req.path` is already relative to the app
    /// prefix; the body is raw bytes.
    async fn handle_request(route_id: String, req: Request) -> Result<Response, Error> {{
        if let Some(method) = route_id.strip_prefix("method:") {{
            return match method {{
                "{name}.ping" => Ok(text("pong")),
                other => Err(Error::NotFound(format!("no API method: {{other}}"))),
            }};
        }}

        let body = String::from_utf8_lossy(&req.body).into_owned();
        match (req.method.as_str(), req.path.as_str()) {{
            (_, "/" | "/ping") => Ok(text("pong")),
            // Who is calling. Session authentication binds the caller; a
            // public route still reports the anonymous guest.
            ("GET", "/whoami") => {{
                let user = platform::current_user()?;
                Ok(text(format!(
                    "{{}} <{{}}> [{{}}]",
                    user.name,
                    user.email,
                    user.roles.join(", ")
                )))
            }}
            // Read the app's rows with the typed query. The engine authorizes
            // every row as the caller.
            ("GET", "/tasks") => {{
                let tasks = data::list("Task", &all())?;
                Ok(text(format!("{{}} task(s)", tasks.len())))
            }}
            // Upsert one Task from the JSON body. `EmitEvents` runs the
            // normal validation and `after-*` hooks; use `Silent` to avoid
            // re-entering this app's own handlers.
            ("POST", "/tasks") => {{
                let write = data::WriteOp {{
                    kind: data::OpKind::Upsert,
                    doctype: "Task".to_string(),
                    name: None,
                    data: Some(body),
                    disposition: data::WriteDisposition::EmitEvents,
                }};
                match data::write(&write)? {{
                    Some(doc) => Ok(text(doc.name)),
                    None => Err(Error::Internal("upsert returned no document".to_string())),
                }}
            }}
            // The host allocates naming series (`TASK-.-YYYY-####`).
            ("GET", "/next-name") => Ok(text(data::next_name("TASK-.-YYYY-####")?)),
            // In-app notification through the host's delivery.
            ("POST", "/notify") => {{
                events::notify("Administrator", "in-app", "Task", &body)?;
                Ok(text("sent"))
            }}
            // Fan out to live subscribers on the declared channel.
            ("POST", "/broadcast") => {{
                events::publish("app:announcements", "message", &body)?;
                Ok(text("broadcast"))
            }}
            _ => Err(Error::NotFound(format!("unknown route: {{}}", req.path))),
        }}
    }}

    /// DocType lifecycle event; `data` is the document as JSON. Returning an
    /// error aborts a `before-*` point.
    async fn doctype_event(
        event: String,
        doctype: String,
        name: String,
        _data: String,
    ) -> Result<(), Error> {{
        match event.as_str() {{
            // `data.get` is positional: entry 0 is `name`, or `none`.
            "after-save" => {{
                let stored = data::get(&doctype, &[name.clone()])?
                    .into_iter()
                    .next()
                    .flatten();
                if stored.is_none() {{
                    return Err(Error::NotFound(format!(
                        "{{}} {{}} vanished after save",
                        doctype, name
                    )));
                }}
            }}
            // Register a nightly cron; the worker re-enters `handle_job`
            // with `job_name` as the job type. `jobs::enqueue` is the
            // one-shot equivalent.
            "created" => {{
                jobs::schedule(
                    r#"{{"cron":"0 3 * * *","job_name":"{name}.task_nightly","payload":{{"doctype":"Task"}}}}"#,
                )?;
            }}
            _ => {{}}
        }}
        Ok(())
    }}

    /// One frame of a live stream. Open/close/error arrive through
    /// `handle_stream_event`; `streams::describe` names the transport.
    async fn handle_stream(stream_id: String, chunk: Vec<u8>) -> Result<Vec<u8>, Error> {{
        let info = streams::describe(&stream_id)?;
        if info.transport == "websocket" {{
            events::publish("app:announcements", "frame", &String::from_utf8_lossy(&chunk))?;
        }}
        Ok(chunk)
    }}

    /// Stream lifecycle: `opened`, then chunks, then `closed`/`error`.
    async fn handle_stream_event(stream_id: String, event: StreamEvent) -> Result<(), Error> {{
        let payload = match event {{
            StreamEvent::Opened => format!("opened {{stream_id}}"),
            StreamEvent::Closed => format!("closed {{stream_id}}"),
            StreamEvent::Error(reason) => format!("error {{stream_id}}: {{reason}}"),
        }};
        events::publish("app:announcements", "stream_event", &payload)
    }}

    /// One inbound datagram (UDP/raw); return bytes to answer the peer.
    async fn handle_datagram(
        _stream_id: String,
        data: Vec<u8>,
        _peer: String,
    ) -> Result<Vec<u8>, Error> {{
        Ok(data)
    }}

    /// Run one background job. The worker retries a returned error, then
    /// dead-letters it; there is no silent fallback.
    async fn handle_job(job_type: String, payload: String) -> Result<String, Error> {{
        match job_type.as_str() {{
            "{name}.task_nightly" => Ok(format!("task_nightly ran with {{payload}}")),
            other => Err(Error::NotFound(format!("unknown job: {{other}}"))),
        }}
    }}

    /// Serve one UI asset (script, style, image) same-origin at
    /// `/plugins/{name}/asset/<path>`.
    async fn ui_asset(path: String) -> Result<Vec<u8>, Error> {{
        Err(Error::NotFound(format!("ui asset not found: {{path}}")))
    }}

    /// SSR markup for one dashboard/website widget.
    async fn ui_widget(widget: String, _params: Vec<(String, String)>) -> Result<String, Error> {{
        Err(Error::NotFound(format!("widget not found: {{widget}}")))
    }}
}}

// Generate the component exports (trampolines + ABI).
export!(MyComponent);
"##
    )
}

pub(super) fn write_lib_rs(project_dir: &Path, name: &str) -> Result<()> {
    fs::write(project_dir.join("src").join("lib.rs"), render_lib_rs(name))?;
    Ok(())
}
