//! Host-side supervisor for one app process.
//!
//! The host calls [`Worker::call`] and awaits IPC; it never runs guest code on
//! its own tokio workers. The FIFO contract is the `&mut self` borrow (the
//! host wraps the worker in a mutex): one request is in flight per app, in the
//! order the host queued it. [`Worker::restart`] replaces only this app.

use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::time::Duration;

use anyhow::{Context, Result, bail};
use ferris_wasm::{Request, Response};
use tokio::net::{UnixListener, UnixStream};
use tokio::process::{Child, Command};
use tokio::sync::{mpsc, oneshot};

use crate::protocol::{HostToWorker, WireRequest, WorkerToHost, read_frame, write_frame};

/// How long the supervisor waits for a spawned worker to bind and describe.
pub const START_TIMEOUT: Duration = Duration::from_secs(10);

/// One live app process plus its control socket.
pub struct Worker {
    app: String,
    component: PathBuf,
    binary: PathBuf,
    control: PathBuf,
    child: Child,
    stream: UnixStream,
    routes: Vec<String>,
}

impl Worker {
    /// Spawn `binary` for `component` and wait for its `Ready` frame.
    ///
    /// # Errors
    ///
    /// The socket cannot be bound, the child cannot start, or it does not
    /// describe itself within [`START_TIMEOUT`].
    pub async fn spawn(
        binary: impl Into<PathBuf>,
        component: impl Into<PathBuf>,
        app: &str,
    ) -> Result<Self> {
        let binary = binary.into();
        let component = component.into();
        let control = control_path(app);
        let (child, stream, routes) = spawn_parts(&binary, &component, app, &control).await?;
        Ok(Self {
            app: app.to_string(),
            component,
            binary,
            control,
            child,
            stream,
            routes,
        })
    }

    /// The route ids the component declared.
    #[must_use]
    pub fn routes(&self) -> &[String] {
        &self.routes
    }

    /// The app name.
    #[must_use]
    pub fn app(&self) -> &str {
        &self.app
    }

    /// Ask the worker to describe itself again.
    ///
    /// # Errors
    ///
    /// The worker closed or returned an invalid frame.
    pub async fn describe(&mut self) -> Result<()> {
        write_frame(&mut self.stream, &HostToWorker::Describe).await?;
        match read_frame::<_, WorkerToHost>(&mut self.stream).await? {
            WorkerToHost::Ready { routes, .. } => {
                self.routes = routes;
                Ok(())
            }
            other => bail!("unexpected worker answer to describe: {other:?}"),
        }
    }

    /// Run one request. The caller serializes calls (FIFO) by holding the
    /// worker mutably.
    ///
    /// # Errors
    ///
    /// The guest rejected the request, trapped, or the worker died.
    pub async fn call(&mut self, route_id: &str, request: Request) -> Result<Response> {
        write_frame(
            &mut self.stream,
            &HostToWorker::Request {
                route_id: route_id.to_string(),
                request: WireRequest::from(request),
            },
        )
        .await?;
        match read_frame::<_, WorkerToHost>(&mut self.stream).await? {
            WorkerToHost::Response {
                status,
                headers,
                body,
            } => Ok(Response {
                status,
                headers,
                body,
            }),
            WorkerToHost::Error { message } => bail!("{message}"),
            other => bail!("unexpected worker answer to request: {other:?}"),
        }
    }

    /// Kill the current process and spawn a fresh one for the same component.
    ///
    /// # Errors
    ///
    /// The old process cannot be reaped, or the new one fails to start.
    pub async fn restart(&mut self) -> Result<()> {
        let _ = self.child.start_kill();
        let _ = self.child.wait().await;
        let _ = std::fs::remove_file(&self.control);
        let (child, stream, routes) =
            spawn_parts(&self.binary, &self.component, &self.app, &self.control).await?;
        self.child = child;
        self.stream = stream;
        self.routes = routes;
        Ok(())
    }

    /// Ask the worker to stop and reap it.
    ///
    /// # Errors
    ///
    /// The shutdown frame cannot be written.
    pub async fn shutdown(mut self) -> Result<()> {
        write_frame(&mut self.stream, &HostToWorker::Shutdown).await?;
        let _ = self.child.wait().await;
        let _ = std::fs::remove_file(&self.control);
        Ok(())
    }
}

impl Drop for Worker {
    fn drop(&mut self) {
        let _ = self.child.start_kill();
        let _ = std::fs::remove_file(&self.control);
    }
}

struct Queued {
    route_id: String,
    request: Request,
    reply: oneshot::Sender<Result<Response>>,
}

/// A FIFO queue in front of one app process.
///
/// The host clone-shares the sender; a background task owns the [`Worker`] and
/// processes one request at a time in send order. The host never runs guest
/// code, so its own workers stay free while the queue drains.
pub struct AppQueue {
    sender: mpsc::Sender<Queued>,
}

impl AppQueue {
    /// Start the queue and its worker.
    ///
    /// # Errors
    ///
    /// The worker cannot be spawned.
    pub async fn start(
        binary: impl Into<PathBuf>,
        component: impl Into<PathBuf>,
        app: &str,
    ) -> Result<Self> {
        let (sender, mut receiver) = mpsc::channel::<Queued>(256);
        let mut worker = Worker::spawn(binary, component, app).await?;
        tokio::spawn(async move {
            while let Some(job) = receiver.recv().await {
                let result = worker.call(&job.route_id, job.request).await;
                let _ = job.reply.send(result);
            }
            let _ = worker.shutdown().await;
        });
        Ok(Self { sender })
    }

    /// Enqueue one request; the queue answers when its turn arrives.
    ///
    /// # Errors
    ///
    /// The queue is closed, the worker died, or the guest rejected the call.
    pub async fn call(&self, route_id: &str, request: Request) -> Result<Response> {
        let (reply, answer) = oneshot::channel();
        self.sender
            .send(Queued {
                route_id: route_id.to_string(),
                request,
                reply,
            })
            .await
            .map_err(|_| anyhow::anyhow!("the app queue is closed"))?;
        answer
            .await
            .map_err(|_| anyhow::anyhow!("the app queue dropped the request"))?
    }
}

async fn spawn_parts(
    binary: &Path,
    component: &Path,
    app: &str,
    control: &Path,
) -> Result<(Child, UnixStream, Vec<String>)> {
    let _ = std::fs::remove_file(control);
    let listener = UnixListener::bind(control)
        .with_context(|| format!("bind supervisor socket {}", control.display()))?;
    let mut child = Command::new(binary)
        .arg("--control")
        .arg(control)
        .arg("--component")
        .arg(component)
        .arg("--app")
        .arg(app)
        .stdout(Stdio::inherit())
        .stderr(Stdio::inherit())
        .kill_on_drop(true)
        .spawn()
        .with_context(|| format!("spawn {}", binary.display()))?;
    let (mut stream, _) = tokio::time::timeout(START_TIMEOUT, listener.accept())
        .await
        .context("worker did not connect to the supervisor socket")??;
    let ready = tokio::time::timeout(START_TIMEOUT, read_frame::<_, WorkerToHost>(&mut stream))
        .await
        .context("worker did not describe itself in time")??;
    let routes = match ready {
        WorkerToHost::Ready {
            app: ready_app,
            routes,
        } if ready_app == app => routes,
        WorkerToHost::Ready { app: ready_app, .. } => {
            let _ = child.start_kill();
            bail!("worker identified as `{ready_app}`, expected `{app}`");
        }
        other => {
            let _ = child.start_kill();
            bail!("unexpected worker handshake: {other:?}");
        }
    };
    Ok((child, stream, routes))
}

fn control_path(app: &str) -> PathBuf {
    let unique = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_or(0, |duration| duration.as_nanos());
    std::env::temp_dir().join(format!(
        "ferris-appd-{}-{app}-{unique}.sock",
        std::process::id()
    ))
}
