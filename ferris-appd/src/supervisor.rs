//! Host-side supervisor for one app process.
//!
//! The host calls [`Worker::call`] and awaits IPC; it never runs guest code on
//! its own tokio workers. The FIFO contract is the `&mut self` borrow (the
//! host wraps the worker in a mutex): one request is in flight per app, in the
//! order the host queued it. [`Worker::restart`] replaces only this app.

use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::Arc;
use std::time::Duration;

use anyhow::{Context, Result, bail};
use async_trait::async_trait;
use ferris_wasm::{HostApi, Request, Response, UserContext};
use tokio::net::{UnixListener, UnixStream};
use tokio::process::{Child, Command};
use tokio::sync::{mpsc, oneshot};

use crate::cgroup::{Cgroup, CgroupLimits};
use crate::protocol::{
    HostToWorker, ProcessDescriptor, WireRequest, WorkerToHost, read_frame, write_frame,
};
use crate::sandbox::Sandbox;

/// How long the supervisor waits for a spawned worker to bind and describe.
///
/// Ten seconds covers a cold compile on a loaded machine; a worker that misses
/// it is killed and reported.
pub const START_TIMEOUT: Duration = Duration::from_secs(10);

/// Default nice level for an app process.
///
/// The host keeps its own priority (or a lower nice from systemd), so under CPU
/// contention the kernel prefers the host. A negative value needs privileges
/// and is left to the operator.
pub const DEFAULT_APP_NICE: i32 = 10;

/// One live app process plus its control socket.
pub struct Worker {
    app: String,
    component: PathBuf,
    binary: PathBuf,
    control: PathBuf,
    rpc: PathBuf,
    child: Child,
    stream: UnixStream,
    descriptor: ProcessDescriptor,
    api: Arc<dyn HostApi>,
    priority: i32,
    call_timeout: Option<Duration>,
    sandbox: Sandbox,
    cgroup: Option<Cgroup>,
    cgroup_limits: CgroupLimits,
    worlds: Option<PathBuf>,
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
        api: Arc<dyn HostApi>,
    ) -> Result<Self> {
        Self::spawn_with(binary, component, app, api, DEFAULT_APP_NICE, None).await
    }

    /// Spawn with an explicit OS nice level and optional liveness deadline.
    ///
    /// `nice` is the app process's scheduling priority: the host keeps its
    /// default (or a negative value from systemd), so on CPU contention the
    /// kernel prefers the host. `call_timeout` is the supervisor's liveness
    /// watchdog: a guest that does not answer in that window is killed and
    /// restarted. `None` disables it (the external supervisor still owns the
    /// process).
    ///
    /// # Errors
    ///
    /// The same as [`Self::spawn`].
    pub async fn spawn_with(
        binary: impl Into<PathBuf>,
        component: impl Into<PathBuf>,
        app: &str,
        api: Arc<dyn HostApi>,
        priority: i32,
        call_timeout: Option<Duration>,
    ) -> Result<Self> {
        Self::spawn_in(
            binary,
            component,
            app,
            api,
            priority,
            call_timeout,
            Sandbox::None,
            None,
            CgroupLimits::default(),
            None,
        )
        .await
    }

    /// Spawn with the full OS policy: nice, liveness, sandbox and cgroup.
    ///
    /// # Errors
    ///
    /// The socket/child fails, the worker does not describe itself, the
    /// sandbox launcher is missing, or the cgroup cannot be attached.
    #[allow(clippy::too_many_arguments)]
    pub async fn spawn_in(
        binary: impl Into<PathBuf>,
        component: impl Into<PathBuf>,
        app: &str,
        api: Arc<dyn HostApi>,
        priority: i32,
        call_timeout: Option<Duration>,
        sandbox: Sandbox,
        cgroup: Option<Cgroup>,
        cgroup_limits: CgroupLimits,
        worlds: Option<PathBuf>,
    ) -> Result<Self> {
        let binary = binary.into();
        let component = component.into();
        let control = control_path(app);
        let rpc = rpc_path(&control);
        let (mut child, stream, descriptor) = spawn_parts(
            &binary,
            &component,
            app,
            &control,
            &rpc,
            api.clone(),
            priority,
            &sandbox,
            worlds.as_deref(),
        )
        .await?;
        if let Some(cgroup) = &cgroup {
            let pid = child.id().context("the worker has no pid")?;
            if let Err(error) = cgroup.attach(pid, &cgroup_limits) {
                let _ = child.start_kill();
                bail!("attach app `{app}` to its cgroup: {error:#}");
            }
        }
        Ok(Self {
            app: app.to_string(),
            component,
            binary,
            control,
            rpc,
            child,
            stream,
            descriptor,
            api,
            priority,
            call_timeout,
            sandbox,
            cgroup,
            cgroup_limits,
            worlds,
        })
    }

    /// The child's OS process id, for cgroups and diagnostics.
    #[must_use]
    pub fn pid(&self) -> Option<u32> {
        self.child.id()
    }

    /// RSS and CPU time of the app process, read from `/proc`.
    ///
    /// # Errors
    ///
    /// The pid is unknown or `/proc` cannot be read.
    pub fn metrics(&self) -> Result<crate::metrics::ProcessMetrics> {
        let pid = self.pid().context("the worker has no pid")?;
        crate::metrics::read(pid)
    }

    /// Stop the app process without killing it (`SIGSTOP`).
    ///
    /// Safe between calls; do not use it mid-call, where it would hold the
    /// app's database transactions and sockets.
    ///
    /// # Errors
    ///
    /// The pid is unknown or `kill` fails.
    pub async fn pause(&self) -> Result<()> {
        let pid = self.pid().context("the worker has no pid")?;
        let status = Command::new("kill")
            .arg("-STOP")
            .arg(pid.to_string())
            .status()
            .await?;
        if !status.success() {
            bail!("kill -STOP {pid} failed");
        }
        Ok(())
    }

    /// Resume a paused app process (`SIGCONT`).
    ///
    /// # Errors
    ///
    /// The pid is unknown or `kill` fails.
    pub async fn resume(&self) -> Result<()> {
        let pid = self.pid().context("the worker has no pid")?;
        let status = Command::new("kill")
            .arg("-CONT")
            .arg(pid.to_string())
            .status()
            .await?;
        if !status.success() {
            bail!("kill -CONT {pid} failed");
        }
        Ok(())
    }

    /// The descriptor the component declared.
    #[must_use]
    pub fn descriptor(&self) -> &ProcessDescriptor {
        &self.descriptor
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
            WorkerToHost::Ready { descriptor, .. } => {
                self.descriptor = descriptor;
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
    #[allow(clippy::single_match_else)]
    pub async fn call(
        &mut self,
        route_id: &str,
        request: Request,
        user: Option<UserContext>,
    ) -> Result<Response> {
        write_frame(
            &mut self.stream,
            &HostToWorker::Request {
                route_id: route_id.to_string(),
                request: WireRequest::from(request),
                user,
            },
        )
        .await?;
        let reply = if let Some(timeout) = self.call_timeout {
            match tokio::time::timeout(timeout, read_frame::<_, WorkerToHost>(&mut self.stream))
                .await
            {
                Ok(reply) => reply?,
                Err(_) => {
                    let _ = self.restart().await;
                    bail!(
                        "app `{}` did not answer within {timeout:?}; its process was restarted",
                        self.app
                    );
                }
            }
        } else {
            read_frame::<_, WorkerToHost>(&mut self.stream).await?
        };
        match reply {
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
            WorkerToHost::Ready { .. } => {
                bail!("unexpected `Ready` answer to a request")
            }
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
        let _ = std::fs::remove_file(&self.rpc);
        let (child, stream, descriptor) = spawn_parts(
            &self.binary,
            &self.component,
            &self.app,
            &self.control,
            &self.rpc,
            self.api.clone(),
            self.priority,
            &self.sandbox,
            self.worlds.as_deref(),
        )
        .await?;
        if let Some(cgroup) = &self.cgroup {
            let pid = child.id().context("the worker has no pid")?;
            cgroup.attach(pid, &self.cgroup_limits)?;
        }
        self.child = child;
        self.stream = stream;
        self.descriptor = descriptor;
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
        let _ = std::fs::remove_file(&self.rpc);
        Ok(())
    }
}

impl Drop for Worker {
    fn drop(&mut self) {
        let _ = self.child.start_kill();
        let _ = std::fs::remove_file(&self.control);
        let _ = std::fs::remove_file(&self.rpc);
    }
}

struct Queued {
    route_id: String,
    request: Request,
    user: Option<UserContext>,
    reply: oneshot::Sender<Result<Response>>,
}

/// A FIFO queue in front of one app process.
///
/// The host clone-shares the sender; a background task owns the [`Worker`] and
/// processes one request at a time in send order. The host never runs guest
/// code, so its own workers stay free while the queue drains.
/// What the server needs from a process app: run a request and report its
/// descriptor. A trait so the router can be tested without spawning a process.
#[async_trait]
pub trait AppCaller: Send + Sync {
    /// Run one request as `user` and return the guest response.
    async fn call(
        &self,
        route_id: &str,
        request: Request,
        user: Option<UserContext>,
    ) -> Result<Response>;

    /// The descriptor the app declared at boot.
    fn descriptor(&self) -> &ProcessDescriptor;
}

#[derive(Clone)]
pub struct AppQueue {
    sender: mpsc::Sender<Queued>,
    descriptor: ProcessDescriptor,
}

#[async_trait]
impl AppCaller for AppQueue {
    async fn call(
        &self,
        route_id: &str,
        request: Request,
        user: Option<UserContext>,
    ) -> Result<Response> {
        AppQueue::call(self, route_id, request, user).await
    }

    fn descriptor(&self) -> &ProcessDescriptor {
        &self.descriptor
    }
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
        api: Arc<dyn HostApi>,
    ) -> Result<Self> {
        Self::start_with(
            binary,
            component,
            app,
            api,
            DEFAULT_APP_NICE,
            None,
            Sandbox::None,
            None,
            CgroupLimits::default(),
            None,
        )
        .await
    }

    /// Start with the full OS policy and the app's world root (for grants and
    /// filesystem). [`Self::start`] uses the in-process defaults.
    ///
    /// # Errors
    ///
    /// The worker cannot be spawned.
    #[allow(clippy::too_many_arguments)]
    pub async fn start_with(
        binary: impl Into<PathBuf>,
        component: impl Into<PathBuf>,
        app: &str,
        api: Arc<dyn HostApi>,
        priority: i32,
        call_timeout: Option<Duration>,
        sandbox: Sandbox,
        cgroup: Option<Cgroup>,
        cgroup_limits: CgroupLimits,
        worlds: Option<PathBuf>,
    ) -> Result<Self> {
        let (sender, mut receiver) = mpsc::channel::<Queued>(256);
        let mut worker = Worker::spawn_in(
            binary,
            component,
            app,
            api,
            priority,
            call_timeout,
            sandbox,
            cgroup,
            cgroup_limits,
            worlds,
        )
        .await?;
        let descriptor = worker.descriptor().clone();
        tokio::spawn(async move {
            while let Some(job) = receiver.recv().await {
                let result = worker.call(&job.route_id, job.request, job.user).await;
                let _ = job.reply.send(result);
            }
            let _ = worker.shutdown().await;
        });
        Ok(Self { sender, descriptor })
    }

    /// The descriptor the app declared at boot.
    #[must_use]
    pub fn descriptor(&self) -> &ProcessDescriptor {
        &self.descriptor
    }

    /// Enqueue one request; the queue answers when its turn arrives.
    ///
    /// # Errors
    ///
    /// The queue is closed, the worker died, or the guest rejected the call.
    pub async fn call(
        &self,
        route_id: &str,
        request: Request,
        user: Option<UserContext>,
    ) -> Result<Response> {
        let (reply, answer) = oneshot::channel();
        self.sender
            .send(Queued {
                route_id: route_id.to_string(),
                request,
                user,
                reply,
            })
            .await
            .map_err(|_| anyhow::anyhow!("the app queue is closed"))?;
        answer
            .await
            .map_err(|_| anyhow::anyhow!("the app queue dropped the request"))?
    }
}

#[allow(clippy::wildcard_enum_match_arm, clippy::too_many_arguments)]
async fn spawn_parts(
    binary: &Path,
    component: &Path,
    app: &str,
    control: &Path,
    rpc: &Path,
    api: Arc<dyn HostApi>,
    priority: i32,
    sandbox: &Sandbox,
    worlds: Option<&Path>,
) -> Result<(Child, UnixStream, ProcessDescriptor)> {
    let _ = std::fs::remove_file(control);
    let _ = std::fs::remove_file(rpc);
    let control_listener = UnixListener::bind(control)
        .with_context(|| format!("bind supervisor socket {}", control.display()))?;
    let rpc_listener = UnixListener::bind(rpc)
        .with_context(|| format!("bind host RPC socket {}", rpc.display()))?;
    let mut command = std::process::Command::new("nice");
    command
        .arg("-n")
        .arg(priority.to_string())
        .arg(binary)
        .arg("--control")
        .arg(control)
        .arg("--rpc")
        .arg(rpc)
        .arg("--component")
        .arg(component)
        .arg("--app")
        .arg(app);
    if let Some(worlds) = worlds {
        command.arg("--worlds").arg(worlds);
    }
    let command = sandbox.wrap(command)?;
    let mut command = tokio::process::Command::from(command);
    let mut child = command
        .stdout(Stdio::inherit())
        .stderr(Stdio::inherit())
        .kill_on_drop(true)
        .spawn()
        .with_context(|| format!("spawn {}", binary.display()))?;
    let accepted = tokio::time::timeout(START_TIMEOUT, async {
        tokio::join!(control_listener.accept(), rpc_listener.accept())
    })
    .await
    .context("worker did not connect to the supervisor sockets")?;
    let (control_stream, rpc_stream) = match accepted {
        (Ok((stream, _)), Ok((rpc_stream, _))) => (stream, rpc_stream),
        (Err(error), _) | (_, Err(error)) => return Err(error.into()),
    };
    tokio::spawn(crate::host_rpc::serve(rpc_stream, api));
    let mut stream = control_stream;
    let ready = tokio::time::timeout(START_TIMEOUT, read_frame::<_, WorkerToHost>(&mut stream))
        .await
        .context("worker did not describe itself in time")??;
    let descriptor = match ready {
        WorkerToHost::Ready {
            app: ready_app,
            descriptor,
        } if ready_app == app => descriptor,
        WorkerToHost::Ready { .. } => {
            let _ = child.start_kill();
            bail!("worker identified as another app, expected `{app}`");
        }
        WorkerToHost::Response { .. } | WorkerToHost::Error { .. } => {
            let _ = child.start_kill();
            bail!("unexpected worker handshake: expected `Ready`");
        }
    };
    Ok((child, stream, descriptor))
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

fn rpc_path(control: &Path) -> PathBuf {
    control.with_extension("rpc.sock")
}
