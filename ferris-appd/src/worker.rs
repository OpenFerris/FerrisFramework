//! The app process: load one component and serve the supervisor over a Unix
//! socket.
//!
//! The guest is the only thing that runs on this process's CPU. A trap exits
//! the process after reporting the error, so the supervisor sees the failure
//! and restarts **this** app; the host process is untouched.

use std::path::{Path, PathBuf};
use std::sync::Arc;

use anyhow::{Context, Result};
use ferris_wasm::{
    Plugin, RealHostState, Request, Response, RuntimeConfig, SharedRuntime, WasmError,
};
use tokio::net::UnixStream;

use crate::protocol::{
    HostToWorker, ProcessDescriptor, ProcessMethod, ProcessRoute, WorkerToHost, read_frame,
    write_frame,
};

/// Connect to the supervisor and serve the app until `Shutdown` or failure.
///
/// # Errors
///
/// The socket, the component, the runtime, or the guest load/describe fails.
#[allow(clippy::large_futures, clippy::too_many_lines)]
pub async fn run(
    control: &Path,
    rpc: &Path,
    worlds: Option<&Path>,
    component: &Path,
    app: &str,
) -> Result<()> {
    let mut stream = UnixStream::connect(control)
        .await
        .with_context(|| format!("connect to supervisor at {}", control.display()))?;
    let runtime =
        Arc::new(SharedRuntime::new(RuntimeConfig::default()).context("build the wasm runtime")?);
    let api = Arc::new(crate::remote::RemoteHostApi::connect(rpc).await?);
    let mut state = RealHostState::new(api);
    state.set_worlds_root(worlds.map(Path::to_path_buf));
    let plugin = Plugin::from_file(&runtime, state, app.to_string(), component)
        .await
        .with_context(|| format!("load component {}", component.display()))?;
    let described = plugin.describe().await.context("describe the app")?;
    write_frame(
        &mut stream,
        &WorkerToHost::Ready {
            app: app.to_string(),
            descriptor: process_descriptor(&described),
        },
    )
    .await?;

    loop {
        let message: HostToWorker = match read_frame(&mut stream).await {
            Ok(message) => message,
            // The supervisor closed the socket (shutdown or restart).
            Err(_) => break,
        };
        match message {
            HostToWorker::Describe => {
                let described = plugin.describe().await.context("describe the app")?;
                write_frame(
                    &mut stream,
                    &WorkerToHost::Ready {
                        app: app.to_string(),
                        descriptor: process_descriptor(&described),
                    },
                )
                .await?;
            }
            HostToWorker::Request {
                route_id,
                request,
                user,
            } => {
                let request: Request = request.into();
                let user = user.as_ref().map(crate::protocol::user_from_context);
                match plugin
                    .handle_request_for_route_owned(&route_id, request, user)
                    .await
                {
                    Ok(response) => {
                        write_frame(&mut stream, &WorkerToHost::from(response)).await?;
                    }
                    Err(error) => {
                        let trap = matches!(error, WasmError::Trap { .. });
                        write_frame(
                            &mut stream,
                            &WorkerToHost::Error {
                                message: error.to_string(),
                            },
                        )
                        .await?;
                        if trap {
                            // Fail-fast at the **worker** boundary: the
                            // supervisor restarts this app, not the host.
                            std::process::exit(101);
                        }
                    }
                }
            }
            HostToWorker::DoctypeEvent {
                event,
                doctype,
                name,
                data,
                user,
            } => {
                let user = user.as_ref().map(crate::protocol::user_from_context);
                match plugin
                    .on_doctype_event(&event, &doctype, &name, &data, user)
                    .await
                {
                    Ok(()) => {
                        write_frame(&mut stream, &WorkerToHost::Ack).await?;
                    }
                    Err(error) => {
                        let trap = matches!(error, WasmError::Trap { .. });
                        write_frame(
                            &mut stream,
                            &WorkerToHost::Error {
                                message: error.to_string(),
                            },
                        )
                        .await?;
                        if trap {
                            std::process::exit(101);
                        }
                    }
                }
            }
            HostToWorker::StreamChunk { stream_id, chunk } => {
                match plugin.handle_stream(&stream_id, &chunk).await {
                    Ok(bytes) => {
                        write_frame(&mut stream, &WorkerToHost::StreamReply { stream_id, bytes })
                            .await?;
                    }
                    Err(error) => {
                        write_frame(
                            &mut stream,
                            &WorkerToHost::Error {
                                message: error.to_string(),
                            },
                        )
                        .await?;
                    }
                }
            }
            HostToWorker::StreamEvent { stream_id, event } => {
                let event = match event.as_str() {
                    "opened" => ferris_wasm::StreamEvent::Opened,
                    "closed" => ferris_wasm::StreamEvent::Closed,
                    other => ferris_wasm::StreamEvent::Error(other.to_string()),
                };
                match plugin.on_stream_event(&stream_id, event).await {
                    Ok(()) => write_frame(&mut stream, &WorkerToHost::Ack).await?,
                    Err(error) => {
                        write_frame(
                            &mut stream,
                            &WorkerToHost::Error {
                                message: error.to_string(),
                            },
                        )
                        .await?;
                    }
                }
            }
            HostToWorker::Datagram {
                stream_id,
                data,
                peer,
            } => match plugin.handle_datagram(&stream_id, &data, &peer).await {
                Ok(bytes) => {
                    write_frame(&mut stream, &WorkerToHost::StreamReply { stream_id, bytes })
                        .await?;
                }
                Err(error) => {
                    write_frame(
                        &mut stream,
                        &WorkerToHost::Error {
                            message: error.to_string(),
                        },
                    )
                    .await?;
                }
            },
            HostToWorker::UiAsset { path } => match plugin.ui_asset(&path).await {
                Ok(bytes) => {
                    write_frame(&mut stream, &WorkerToHost::UiAsset { bytes }).await?;
                }
                Err(error) => {
                    write_frame(
                        &mut stream,
                        &WorkerToHost::Error {
                            message: error.to_string(),
                        },
                    )
                    .await?;
                }
            },
            HostToWorker::UiWidget {
                widget,
                params,
                user,
            } => {
                let user = user.as_ref().map(crate::protocol::user_from_context);
                match plugin.ui_widget_as(&widget, &params, user).await {
                    Ok(markup) => {
                        write_frame(&mut stream, &WorkerToHost::UiWidget { markup }).await?;
                    }
                    Err(error) => {
                        write_frame(
                            &mut stream,
                            &WorkerToHost::Error {
                                message: error.to_string(),
                            },
                        )
                        .await?;
                    }
                }
            }
            HostToWorker::Job {
                job_type,
                payload,
                user,
                timeout_ms,
                job_id,
            } => {
                let user = user.as_ref().map(crate::protocol::user_from_context);
                let timeout = timeout_ms.map(std::time::Duration::from_millis);
                match plugin
                    .on_job(&job_type, &payload, user, timeout, job_id.as_deref())
                    .await
                {
                    Ok(output) => {
                        write_frame(&mut stream, &WorkerToHost::Job { output }).await?;
                    }
                    Err(error) => {
                        write_frame(
                            &mut stream,
                            &WorkerToHost::Error {
                                message: error.to_string(),
                            },
                        )
                        .await?;
                    }
                }
            }
            HostToWorker::Shutdown => break,
        }
    }
    Ok(())
}

/// Route ids a descriptor declares, for the supervisor's dispatch table.
fn process_descriptor(descriptor: &ferris_wasm::Descriptor) -> ProcessDescriptor {
    let routes = descriptor
        .routes()
        .into_iter()
        .map(|route| ProcessRoute {
            id: route.id.clone(),
            method: route.method.clone(),
            path: route.path.clone(),
            kind: match route.kind {
                ferris_wasm::ferris::framework::descriptor_network::RouteKind::Http => "http",
                ferris_wasm::ferris::framework::descriptor_network::RouteKind::Stream => "stream",
            }
            .to_string(),
            auth: auth_name(route.auth.as_ref()),
            body_limit: route.body_limit,
        })
        .collect();
    let methods = descriptor
        .methods()
        .into_iter()
        .map(|method| ProcessMethod {
            name: method.name.clone(),
            params: method.params.clone(),
            returns: method.returns.clone(),
            description: method.description.clone(),
            overrides: method.overrides,
        })
        .collect();
    ProcessDescriptor {
        routes,
        methods,
        auth_mode: auth_name(Some(&descriptor.auth_mode())),
    }
}

fn auth_name(auth: Option<&ferris_wasm::RouteAuth>) -> String {
    match auth {
        None => "inherit".to_string(),
        Some(ferris_wasm::RouteAuth::None) => "none".to_string(),
        Some(ferris_wasm::RouteAuth::Session) => "session".to_string(),
        Some(ferris_wasm::RouteAuth::Capability(capability)) => {
            format!("capability:{capability}")
        }
    }
}

/// The default fixture path used by the spike test, resolved from the
/// repository root. Kept here so the binary can also be launched by hand.
#[must_use]
pub fn default_probe_component() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .join("../ferris-wasm/tests/fixtures/probe-unbounded/target/wasm32-wasip2/debug/probe_unbounded.wasm")
}

/// A `Response` body as UTF-8, for the test and the CLI.
///
/// # Errors
///
/// The body is not UTF-8.
pub fn text_body(response: &Response) -> Result<String> {
    String::from_utf8(response.body.clone()).context("response body is not UTF-8")
}
