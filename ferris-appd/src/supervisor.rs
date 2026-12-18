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

/// How long the supervisor waits for a spawned worker to bind and describe.
///
/// A cold compile is not ten seconds on every machine: a large component (a
/// 4.5 MiB app) with an empty wasmtime cache and a loaded CPU exceeded the old
/// window during `ferris dev`, and the worker was killed before its `Ready`
/// frame. Thirty seconds leaves room for that first compile without turning a
/// hung worker into an infinite wait; a worker that misses it is still killed
/// and reported.
pub const START_TIMEOUT: Duration = Duration::from_secs(30);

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
            None,
            CgroupLimits::default(),
            None,
        )
        .await
    }

    /// Spawn with the full OS policy: nice, liveness and cgroup.
    ///
    /// # Errors
    ///
    /// The socket/child fails, the worker does not describe itself, or the
    /// cgroup cannot be attached.
    #[allow(clippy::too_many_arguments)]
    pub async fn spawn_in(
        binary: impl Into<PathBuf>,
        component: impl Into<PathBuf>,
        app: &str,
        api: Arc<dyn HostApi>,
        priority: i32,
        call_timeout: Option<Duration>,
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
    #[allow(clippy::missing_const_for_fn)]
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
            WorkerToHost::Ack => bail!("unexpected `Ack` answer to a request"),
            WorkerToHost::StreamReply { .. } => {
                bail!("unexpected `StreamReply` answer to a request")
            }
            WorkerToHost::UiAsset { .. }
            | WorkerToHost::UiWidget { .. }
            | WorkerToHost::Job { .. } => {
                bail!("unexpected UI/job answer to a request")
            }
            WorkerToHost::Ready { .. } => {
                bail!("unexpected `Ready` answer to a request")
            }
        }
    }

    /// Forward one stream chunk to `handle-stream`.
    ///
    /// # Errors
    ///
    /// The worker closed, trapped, or returned an invalid frame.
    pub async fn stream_chunk(&mut self, stream_id: &str, chunk: &[u8]) -> Result<Vec<u8>> {
        write_frame(
            &mut self.stream,
            &HostToWorker::StreamChunk {
                stream_id: stream_id.to_string(),
                chunk: chunk.to_vec(),
            },
        )
        .await?;
        match read_frame::<_, WorkerToHost>(&mut self.stream).await? {
            WorkerToHost::StreamReply {
                stream_id: got,
                bytes,
            } if got == stream_id => Ok(bytes),
            WorkerToHost::Error { message } => bail!("{message}"),
            other => bail!("unexpected worker answer to stream chunk: {other:?}"),
        }
    }

    /// Forward a stream lifecycle event.
    ///
    /// # Errors
    ///
    /// The worker closed or rejected the event.
    pub async fn stream_event(&mut self, stream_id: &str, event: &str) -> Result<()> {
        write_frame(
            &mut self.stream,
            &HostToWorker::StreamEvent {
                stream_id: stream_id.to_string(),
                event: event.to_string(),
            },
        )
        .await?;
        match read_frame::<_, WorkerToHost>(&mut self.stream).await? {
            WorkerToHost::Ack => Ok(()),
            WorkerToHost::StreamReply { .. } => {
                bail!("unexpected `StreamReply` answer to a doctype event")
            }
            WorkerToHost::Error { message } => bail!("{message}"),
            other => bail!("unexpected worker answer to stream event: {other:?}"),
        }
    }

    /// Forward one datagram to `handle-datagram`.
    ///
    /// # Errors
    ///
    /// The worker closed or rejected the datagram.
    pub async fn datagram(&mut self, stream_id: &str, data: &[u8], peer: &str) -> Result<Vec<u8>> {
        write_frame(
            &mut self.stream,
            &HostToWorker::Datagram {
                stream_id: stream_id.to_string(),
                data: data.to_vec(),
                peer: peer.to_string(),
            },
        )
        .await?;
        match read_frame::<_, WorkerToHost>(&mut self.stream).await? {
            WorkerToHost::StreamReply { bytes, .. } => Ok(bytes),
            WorkerToHost::Error { message } => bail!("{message}"),
            other => bail!("unexpected worker answer to datagram: {other:?}"),
        }
    }

    /// Serve one UI asset through the worker's `ui-asset`.
    ///
    /// # Errors
    ///
    /// The guest rejected the path, trapped, or the worker died.
    pub async fn ui_asset(&mut self, path: &str) -> Result<Vec<u8>> {
        write_frame(
            &mut self.stream,
            &HostToWorker::UiAsset {
                path: path.to_string(),
            },
        )
        .await?;
        match read_frame::<_, WorkerToHost>(&mut self.stream).await? {
            WorkerToHost::UiAsset { bytes } => Ok(bytes),
            WorkerToHost::Error { message } => bail!("{message}"),
            other => bail!("unexpected worker answer to ui-asset: {other:?}"),
        }
    }

    /// Render one widget's SSR markup through `ui-widget`.
    ///
    /// # Errors
    ///
    /// The guest rejected the widget, trapped, or the worker died.
    pub async fn ui_widget(
        &mut self,
        widget: &str,
        params: &[(String, String)],
        user: Option<UserContext>,
    ) -> Result<String> {
        write_frame(
            &mut self.stream,
            &HostToWorker::UiWidget {
                widget: widget.to_string(),
                params: params.to_vec(),
                user,
            },
        )
        .await?;
        match read_frame::<_, WorkerToHost>(&mut self.stream).await? {
            WorkerToHost::UiWidget { markup } => Ok(markup),
            WorkerToHost::Error { message } => bail!("{message}"),
            other => bail!("unexpected worker answer to ui-widget: {other:?}"),
        }
    }

    /// Run one `handle-job` in the worker.
    ///
    /// # Errors
    ///
    /// The guest rejected the job, trapped, or the worker died.
    pub async fn job(
        &mut self,
        job_type: &str,
        payload: &str,
        user: Option<UserContext>,
        timeout: Option<Duration>,
        job_id: Option<&str>,
    ) -> Result<String> {
        write_frame(
            &mut self.stream,
            &HostToWorker::Job {
                job_type: job_type.to_string(),
                payload: payload.to_string(),
                user,
                timeout_ms: timeout
                    .map(|limit| u64::try_from(limit.as_millis()).unwrap_or(u64::MAX)),
                job_id: job_id.map(str::to_string),
            },
        )
        .await?;
        match read_frame::<_, WorkerToHost>(&mut self.stream).await? {
            WorkerToHost::Job { output } => Ok(output),
            WorkerToHost::Error { message } => bail!("{message}"),
            other => bail!("unexpected worker answer to handle-job: {other:?}"),
        }
    }

    /// Forward one `DocType` lifecycle event to the worker.
    ///
    /// # Errors
    ///
    /// The guest rejected the event, trapped, or the worker died.
    #[allow(clippy::single_match_else)]
    pub async fn doctype_event(
        &mut self,
        event: &str,
        doctype: &str,
        name: &str,
        data: &str,
        user: Option<UserContext>,
    ) -> Result<()> {
        write_frame(
            &mut self.stream,
            &HostToWorker::DoctypeEvent {
                event: event.to_string(),
                doctype: doctype.to_string(),
                name: name.to_string(),
                data: data.to_string(),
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
            WorkerToHost::Ack => Ok(()),
            WorkerToHost::StreamReply { .. } => {
                bail!("unexpected `StreamReply` answer to a doctype event")
            }
            WorkerToHost::Error { message } => bail!("{message}"),
            WorkerToHost::Response { .. } | WorkerToHost::Ready { .. } => {
                bail!("unexpected worker answer to a doctype event")
            }
            WorkerToHost::UiAsset { .. }
            | WorkerToHost::UiWidget { .. }
            | WorkerToHost::Job { .. } => {
                bail!("unexpected UI/job answer to a doctype event")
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

enum Queued {
    Request {
        route_id: String,
        request: Request,
        user: Option<UserContext>,
        reply: oneshot::Sender<Result<Response>>,
    },
    DoctypeEvent {
        event: String,
        doctype: String,
        name: String,
        data: String,
        user: Option<UserContext>,
        reply: oneshot::Sender<Result<()>>,
    },
    StreamChunk {
        stream_id: String,
        chunk: Vec<u8>,
        reply: oneshot::Sender<Result<Vec<u8>>>,
    },
    StreamEvent {
        stream_id: String,
        event: String,
        reply: oneshot::Sender<Result<()>>,
    },
    Datagram {
        stream_id: String,
        data: Vec<u8>,
        peer: String,
        reply: oneshot::Sender<Result<Vec<u8>>>,
    },
    UiAsset {
        path: String,
        reply: oneshot::Sender<Result<Vec<u8>>>,
    },
    UiWidget {
        widget: String,
        params: Vec<(String, String)>,
        user: Option<UserContext>,
        reply: oneshot::Sender<Result<String>>,
    },
    Job {
        job_type: String,
        payload: String,
        user: Option<UserContext>,
        timeout: Option<Duration>,
        job_id: Option<String>,
        reply: oneshot::Sender<Result<String>>,
    },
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

    /// The latest `/proc` metrics, when the caller keeps them.
    fn metrics(&self) -> Option<crate::metrics::ProcessMetrics> {
        None
    }

    /// Whether the worker is executing a call right now.
    ///
    /// A DocType event fired by the app's own write cannot be delivered while
    /// its worker is blocked on that call: the queue is FIFO and the worker is
    /// the only consumer. The hook skips it instead of waiting forever.
    fn is_busy(&self) -> bool {
        false
    }

    /// The host API backing this caller, for stream registration.
    fn host_api(&self) -> Option<Arc<dyn HostApi>> {
        None
    }

    /// Forward one `DocType` lifecycle event to the app process.
    ///
    /// Defaults to a no-op so mock callers (tests) keep working.
    async fn doctype_event(
        &self,
        event: &str,
        doctype: &str,
        name: &str,
        data: &str,
        user: Option<UserContext>,
    ) -> Result<()> {
        let _ = (event, doctype, name, data, user);
        Ok(())
    }

    async fn stream_chunk(&self, stream_id: &str, chunk: &[u8]) -> Result<Vec<u8>> {
        let _ = (stream_id, chunk);
        anyhow::bail!("process streams are not supported by this caller")
    }

    async fn stream_event(&self, stream_id: &str, event: &str) -> Result<()> {
        let _ = (stream_id, event);
        Ok(())
    }

    async fn datagram(&self, stream_id: &str, data: &[u8], peer: &str) -> Result<Vec<u8>> {
        let _ = (stream_id, data, peer);
        anyhow::bail!("process datagrams are not supported by this caller")
    }

    /// Serve one UI asset through the app process.
    async fn ui_asset(&self, path: &str) -> Result<Vec<u8>> {
        let _ = path;
        anyhow::bail!("process UI assets are not supported by this caller")
    }

    /// Render one widget's SSR markup through the app process.
    async fn ui_widget(
        &self,
        widget: &str,
        params: &[(String, String)],
        user: Option<UserContext>,
    ) -> Result<String> {
        let _ = (widget, params, user);
        anyhow::bail!("process UI widgets are not supported by this caller")
    }

    /// Run one `handle-job` in the app process.
    async fn job(
        &self,
        job_type: &str,
        payload: &str,
        user: Option<UserContext>,
        timeout: Option<Duration>,
        job_id: Option<&str>,
    ) -> Result<String> {
        let _ = (job_type, payload, user, timeout, job_id);
        anyhow::bail!("process jobs are not supported by this caller")
    }
}

#[derive(Clone)]
pub struct AppQueue {
    sender: mpsc::Sender<Queued>,
    descriptor: ProcessDescriptor,
    metrics: Arc<std::sync::Mutex<Option<crate::metrics::ProcessMetrics>>>,
    api: Arc<dyn HostApi>,
    busy: Arc<std::sync::atomic::AtomicBool>,
}

#[async_trait]
impl AppCaller for AppQueue {
    async fn call(
        &self,
        route_id: &str,
        request: Request,
        user: Option<UserContext>,
    ) -> Result<Response> {
        Self::call(self, route_id, request, user).await
    }

    fn descriptor(&self) -> &ProcessDescriptor {
        &self.descriptor
    }

    fn metrics(&self) -> Option<crate::metrics::ProcessMetrics> {
        *self
            .metrics
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
    }

    fn host_api(&self) -> Option<Arc<dyn HostApi>> {
        Some(Arc::clone(&self.api))
    }

    fn is_busy(&self) -> bool {
        self.busy.load(std::sync::atomic::Ordering::Relaxed)
    }

    async fn doctype_event(
        &self,
        event: &str,
        doctype: &str,
        name: &str,
        data: &str,
        user: Option<UserContext>,
    ) -> Result<()> {
        Self::doctype_event(self, event, doctype, name, data, user).await
    }

    async fn stream_chunk(&self, stream_id: &str, chunk: &[u8]) -> Result<Vec<u8>> {
        Self::stream_chunk(self, stream_id, chunk).await
    }

    async fn stream_event(&self, stream_id: &str, event: &str) -> Result<()> {
        Self::stream_event(self, stream_id, event).await
    }

    async fn datagram(&self, stream_id: &str, data: &[u8], peer: &str) -> Result<Vec<u8>> {
        Self::datagram(self, stream_id, data, peer).await
    }

    async fn ui_asset(&self, path: &str) -> Result<Vec<u8>> {
        Self::ui_asset(self, path).await
    }

    async fn ui_widget(
        &self,
        widget: &str,
        params: &[(String, String)],
        user: Option<UserContext>,
    ) -> Result<String> {
        Self::ui_widget(self, widget, params, user).await
    }

    async fn job(
        &self,
        job_type: &str,
        payload: &str,
        user: Option<UserContext>,
        timeout: Option<Duration>,
        job_id: Option<&str>,
    ) -> Result<String> {
        Self::job(self, job_type, payload, user, timeout, job_id).await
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
        cgroup: Option<Cgroup>,
        cgroup_limits: CgroupLimits,
        worlds: Option<PathBuf>,
    ) -> Result<Self> {
        let (sender, mut receiver) = mpsc::channel::<Queued>(256);
        let queue_api = Arc::clone(&api);
        let mut worker = Worker::spawn_in(
            binary,
            component,
            app,
            api,
            priority,
            call_timeout,
            cgroup,
            cgroup_limits,
            worlds,
        )
        .await?;
        let descriptor = worker.descriptor().clone();
        let metrics = Arc::new(std::sync::Mutex::new(worker.metrics().ok()));
        let metrics_task = Arc::clone(&metrics);
        let busy = Arc::new(std::sync::atomic::AtomicBool::new(false));
        let task_busy = Arc::clone(&busy);
        tokio::spawn(async move {
            while let Some(job) = receiver.recv().await {
                task_busy.store(true, std::sync::atomic::Ordering::Relaxed);
                match job {
                    Queued::Request {
                        route_id,
                        request,
                        user,
                        reply,
                    } => {
                        let result = worker.call(&route_id, request, user).await;
                        let _ = reply.send(result);
                    }
                    Queued::DoctypeEvent {
                        event,
                        doctype,
                        name,
                        data,
                        user,
                        reply,
                    } => {
                        let result = worker
                            .doctype_event(&event, &doctype, &name, &data, user)
                            .await;
                        let _ = reply.send(result);
                    }
                    Queued::StreamChunk {
                        stream_id,
                        chunk,
                        reply,
                    } => {
                        let result = worker.stream_chunk(&stream_id, &chunk).await;
                        let _ = reply.send(result);
                    }
                    Queued::StreamEvent {
                        stream_id,
                        event,
                        reply,
                    } => {
                        let result = worker.stream_event(&stream_id, &event).await;
                        let _ = reply.send(result);
                    }
                    Queued::Datagram {
                        stream_id,
                        data,
                        peer,
                        reply,
                    } => {
                        let result = worker.datagram(&stream_id, &data, &peer).await;
                        let _ = reply.send(result);
                    }
                    Queued::UiAsset { path, reply } => {
                        let result = worker.ui_asset(&path).await;
                        let _ = reply.send(result);
                    }
                    Queued::UiWidget {
                        widget,
                        params,
                        user,
                        reply,
                    } => {
                        let result = worker.ui_widget(&widget, &params, user).await;
                        let _ = reply.send(result);
                    }
                    Queued::Job {
                        job_type,
                        payload,
                        user,
                        timeout,
                        job_id,
                        reply,
                    } => {
                        let result = worker
                            .job(&job_type, &payload, user, timeout, job_id.as_deref())
                            .await;
                        let _ = reply.send(result);
                    }
                }
                task_busy.store(false, std::sync::atomic::Ordering::Relaxed);
                if let Ok(snapshot) = worker.metrics() {
                    *metrics_task
                        .lock()
                        .unwrap_or_else(std::sync::PoisonError::into_inner) = Some(snapshot);
                }
            }
            let _ = worker.shutdown().await;
        });
        Ok(Self {
            sender,
            descriptor,
            metrics,
            api: queue_api,
            busy,
        })
    }

    /// Replace the host-facing descriptor with one enriched from the app
    /// world's fixture definitions (routes/methods live in fixtures).
    #[must_use]
    pub fn with_descriptor(mut self, descriptor: ProcessDescriptor) -> Self {
        self.descriptor = descriptor;
        self
    }

    /// The descriptor the app declared at boot.
    #[must_use]
    #[allow(clippy::missing_const_for_fn)]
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
            .send(Queued::Request {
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

    /// Enqueue one `DocType` lifecycle event; the queue answers when its turn
    /// arrives.
    ///
    /// # Errors
    ///
    /// The queue is closed, the worker died, or the guest rejected the event.
    pub async fn doctype_event(
        &self,
        event: &str,
        doctype: &str,
        name: &str,
        data: &str,
        user: Option<UserContext>,
    ) -> Result<()> {
        let (reply, answer) = oneshot::channel();
        self.sender
            .send(Queued::DoctypeEvent {
                event: event.to_string(),
                doctype: doctype.to_string(),
                name: name.to_string(),
                data: data.to_string(),
                user,
                reply,
            })
            .await
            .map_err(|_| anyhow::anyhow!("the app queue is closed"))?;
        answer
            .await
            .map_err(|_| anyhow::anyhow!("the app queue dropped the doctype event"))?
    }

    /// Enqueue one stream chunk.
    ///
    /// # Errors
    ///
    /// The queue is closed or the worker rejected the chunk.
    pub async fn stream_chunk(&self, stream_id: &str, chunk: &[u8]) -> Result<Vec<u8>> {
        let (reply, answer) = oneshot::channel();
        self.sender
            .send(Queued::StreamChunk {
                stream_id: stream_id.to_string(),
                chunk: chunk.to_vec(),
                reply,
            })
            .await
            .map_err(|_| anyhow::anyhow!("the app queue is closed"))?;
        answer
            .await
            .map_err(|_| anyhow::anyhow!("the app queue dropped the stream chunk"))?
    }

    /// Enqueue a stream lifecycle event.
    ///
    /// # Errors
    ///
    /// The queue is closed or the worker rejected the event.
    pub async fn stream_event(&self, stream_id: &str, event: &str) -> Result<()> {
        let (reply, answer) = oneshot::channel();
        self.sender
            .send(Queued::StreamEvent {
                stream_id: stream_id.to_string(),
                event: event.to_string(),
                reply,
            })
            .await
            .map_err(|_| anyhow::anyhow!("the app queue is closed"))?;
        answer
            .await
            .map_err(|_| anyhow::anyhow!("the app queue dropped the stream event"))?
    }

    /// Enqueue one datagram.
    ///
    /// # Errors
    ///
    /// The queue is closed or the worker rejected the datagram.
    pub async fn datagram(&self, stream_id: &str, data: &[u8], peer: &str) -> Result<Vec<u8>> {
        let (reply, answer) = oneshot::channel();
        self.sender
            .send(Queued::Datagram {
                stream_id: stream_id.to_string(),
                data: data.to_vec(),
                peer: peer.to_string(),
                reply,
            })
            .await
            .map_err(|_| anyhow::anyhow!("the app queue is closed"))?;
        answer
            .await
            .map_err(|_| anyhow::anyhow!("the app queue dropped the datagram"))?
    }

    /// Serve one UI asset through the worker queue.
    pub async fn ui_asset(&self, path: &str) -> Result<Vec<u8>> {
        let (reply, answer) = oneshot::channel();
        self.sender
            .send(Queued::UiAsset {
                path: path.to_string(),
                reply,
            })
            .await
            .map_err(|_| anyhow::anyhow!("the app queue is closed"))?;
        answer
            .await
            .map_err(|_| anyhow::anyhow!("the app queue dropped the UI asset"))?
    }

    /// Render one widget through the worker queue.
    pub async fn ui_widget(
        &self,
        widget: &str,
        params: &[(String, String)],
        user: Option<UserContext>,
    ) -> Result<String> {
        let (reply, answer) = oneshot::channel();
        self.sender
            .send(Queued::UiWidget {
                widget: widget.to_string(),
                params: params.to_vec(),
                user,
                reply,
            })
            .await
            .map_err(|_| anyhow::anyhow!("the app queue is closed"))?;
        answer
            .await
            .map_err(|_| anyhow::anyhow!("the app queue dropped the UI widget"))?
    }

    /// Run one `handle-job` through the worker queue.
    pub async fn job(
        &self,
        job_type: &str,
        payload: &str,
        user: Option<UserContext>,
        timeout: Option<Duration>,
        job_id: Option<&str>,
    ) -> Result<String> {
        let (reply, answer) = oneshot::channel();
        self.sender
            .send(Queued::Job {
                job_type: job_type.to_string(),
                payload: payload.to_string(),
                user,
                timeout,
                job_id: job_id.map(str::to_string),
                reply,
            })
            .await
            .map_err(|_| anyhow::anyhow!("the app queue is closed"))?;
        answer
            .await
            .map_err(|_| anyhow::anyhow!("the app queue dropped the job"))?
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
        WorkerToHost::Response { .. }
        | WorkerToHost::Error { .. }
        | WorkerToHost::StreamReply { .. }
        | WorkerToHost::UiAsset { .. }
        | WorkerToHost::UiWidget { .. }
        | WorkerToHost::Job { .. }
        | WorkerToHost::Ack => {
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
