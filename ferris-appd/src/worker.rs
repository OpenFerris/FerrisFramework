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
    Plugin, RealHostApi, RealHostState, Request, Response, RuntimeConfig, SharedRuntime, WasmError,
};
use tokio::net::UnixStream;

use crate::protocol::{HostToWorker, WorkerToHost, read_frame, write_frame};

/// Connect to the supervisor and serve the app until `Shutdown` or failure.
///
/// # Errors
///
/// The socket, the component, the runtime, or the guest load/describe fails.
pub async fn run(control: &Path, component: &Path, app: &str) -> Result<()> {
    let mut stream = UnixStream::connect(control)
        .await
        .with_context(|| format!("connect to supervisor at {}", control.display()))?;
    let runtime =
        Arc::new(SharedRuntime::new(RuntimeConfig::default()).context("build the wasm runtime")?);
    let api = Arc::new(RealHostApi::new(
        ferris_db::memory_db()
            .await
            .context("open the worker's in-memory database")?,
    ));
    let state = RealHostState::new(api);
    let plugin = Plugin::from_file(&runtime, state, app.to_string(), component)
        .await
        .with_context(|| format!("load component {}", component.display()))?;
    let descriptor = plugin.describe().await.context("describe the app")?;
    let routes = declared_routes(&descriptor)?;
    write_frame(
        &mut stream,
        &WorkerToHost::Ready {
            app: app.to_string(),
            routes,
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
                let descriptor = plugin.describe().await.context("describe the app")?;
                let routes = declared_routes(&descriptor)?;
                write_frame(
                    &mut stream,
                    &WorkerToHost::Ready {
                        app: app.to_string(),
                        routes,
                    },
                )
                .await?;
            }
            HostToWorker::Request { route_id, request } => {
                let request: Request = request.into();
                match plugin
                    .handle_request_for_route_owned(&route_id, request, None)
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
            HostToWorker::Shutdown => break,
        }
    }
    Ok(())
}

/// Route ids a descriptor declares, for the supervisor's dispatch table.
fn declared_routes(descriptor: &ferris_wasm::Descriptor) -> Result<Vec<String>> {
    let mut routes = Vec::new();
    for declaration in &descriptor.declarations {
        if let ferris_wasm::ferris::framework::descriptor::Declaration::Route(route) = declaration {
            routes.push(route.id.clone());
        }
    }
    Ok(routes)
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
