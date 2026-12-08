//! Length-prefixed JSON frames between the host supervisor and one app
//! process.
//!
//! The spike keeps the protocol deliberately small: the supervisor asks the
//! worker to describe itself and to run one request at a time. Host imports
//! (data/docstore, http, streams, jobs) are the next phase; the process
//! boundary and the scheduling/restart behaviour are what this crate proves
//! first.

use anyhow::{Context, Result, bail};
use ferris_wasm::{Request, Response, UserContext};
use serde::de::DeserializeOwned;
use serde::{Deserialize, Serialize};
use tokio::io::{AsyncRead, AsyncReadExt, AsyncWrite, AsyncWriteExt};

/// One frame is bounded so a buggy peer cannot make the other side allocate an
/// arbitrary buffer. This is a transport limit, not a guest resource quota.
pub const MAX_FRAME_BYTES: usize = 64 * 1024 * 1024;

/// Rebuild the auth principal an RPC carried.
///
/// `UserContext.name` is the `User` document name (the id) and `email` the
/// address. `User::system_user` takes `(email, full_name)` and mints a fresh
/// id, so calling it with a context directly shifted the identity (email became
/// the id) and broke owner rules. Keep the id and address the caller sent.
#[must_use]
pub fn user_from_context(context: &UserContext) -> ferris_auth::User {
    let mut user = ferris_auth::User::system_user(context.email.clone(), context.email.clone());
    user.id.clone_from(&context.name);
    user.email.clone_from(&context.email);
    user.full_name.clone_from(&context.email);
    user.roles.clone_from(&context.roles);
    user
}

/// What the supervisor asks the worker to do.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub enum HostToWorker {
    /// Run `describe()` again and answer [`WorkerToHost::Ready`].
    Describe,
    /// Run one inbound HTTP request as `user` (the supervisor's caller).
    Request {
        route_id: String,
        request: WireRequest,
        user: Option<UserContext>,
    },
    /// Stop the worker cleanly.
    Shutdown,
    /// One stream chunk for `handle-stream`.
    StreamChunk { stream_id: String, chunk: Vec<u8> },
    /// Stream lifecycle (`opened`/`closed`/`error`).
    StreamEvent { stream_id: String, event: String },
    /// One datagram for `handle-datagram`.
    Datagram {
        stream_id: String,
        data: Vec<u8>,
        peer: String,
    },
    /// Forward one `DocType` lifecycle event to the guest.
    DoctypeEvent {
        event: String,
        doctype: String,
        name: String,
        data: String,
        user: Option<UserContext>,
    },
    /// One UI asset (`ui-asset`).
    UiAsset { path: String },
    /// SSR markup for one widget (`ui-widget`).
    UiWidget {
        widget: String,
        params: Vec<(String, String)>,
        user: Option<UserContext>,
    },
    /// One background job (`handle-job`).
    Job {
        job_type: String,
        payload: String,
        user: Option<UserContext>,
        timeout_ms: Option<u64>,
        job_id: Option<String>,
    },
}

/// What the worker answers.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub enum WorkerToHost {
    /// The component loaded and described itself.
    Ready {
        app: String,
        descriptor: ProcessDescriptor,
    },
    /// A completed request.
    Response {
        status: u16,
        headers: Vec<(String, String)>,
        body: Vec<u8>,
    },
    /// The guest rejected the call or trapped.
    Error { message: String },
    /// Bytes returned by `handle-stream`/`handle-datagram`.
    StreamReply { stream_id: String, bytes: Vec<u8> },
    /// Acknowledgement of a host request that returns no value (e.g. a
    /// `DocType` lifecycle event).
    Ack,
    /// Bytes returned by `ui-asset`.
    UiAsset { bytes: Vec<u8> },
    /// Markup returned by `ui-widget`.
    UiWidget { markup: String },
    /// Output returned by `handle-job`.
    Job { output: String },
}

/// One declared HTTP route, projected from the typed WIT record.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ProcessRoute {
    pub id: String,
    pub method: String,
    pub path: String,
    /// `http` or `stream`.
    pub kind: String,
    /// `none`, `session`, `capability:<name>` or `custom`.
    pub auth: String,
    pub body_limit: Option<u32>,
}

/// One declared API method.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ProcessMethod {
    pub name: String,
    pub params: Vec<(String, String)>,
    pub returns: String,
    pub description: String,
    pub overrides: bool,
}

/// The host-facing descriptor a process app sends on `Ready`.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct ProcessDescriptor {
    pub routes: Vec<ProcessRoute>,
    pub methods: Vec<ProcessMethod>,
    /// The default auth of routes that declare none.
    pub auth_mode: String,
}

/// The wire form of [`Request`]; the in-process type carries a client
/// certificate that the spike does not tunnel yet.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct WireRequest {
    pub method: String,
    pub path: String,
    pub query: String,
    pub headers: Vec<(String, String)>,
    pub body: Vec<u8>,
}

impl From<Request> for WireRequest {
    fn from(request: Request) -> Self {
        Self {
            method: request.method,
            path: request.path,
            query: request.query,
            headers: request.headers,
            body: request.body,
        }
    }
}

impl From<WireRequest> for Request {
    fn from(request: WireRequest) -> Self {
        Self {
            method: request.method,
            path: request.path,
            query: request.query,
            headers: request.headers,
            body: request.body,
            client_identity: None,
        }
    }
}

impl From<Response> for WorkerToHost {
    fn from(response: Response) -> Self {
        Self::Response {
            status: response.status,
            headers: response.headers,
            body: response.body,
        }
    }
}

/// Write one length-prefixed JSON frame.
///
/// # Errors
///
/// The value cannot be serialized, is larger than [`MAX_FRAME_BYTES`], or the
/// socket fails.
#[allow(clippy::future_not_send)]
pub async fn write_frame<W, T>(writer: &mut W, value: &T) -> Result<()>
where
    W: AsyncWrite + Unpin,
    T: Serialize,
{
    let bytes = serde_json::to_vec(value).context("serialize IPC frame")?;
    if bytes.len() > MAX_FRAME_BYTES {
        bail!(
            "IPC frame is {} bytes; the transport limit is {MAX_FRAME_BYTES}",
            bytes.len()
        );
    }
    let len = u32::try_from(bytes.len()).context("IPC frame length does not fit in u32")?;
    writer.write_all(&len.to_le_bytes()).await?;
    writer.write_all(&bytes).await?;
    writer.flush().await?;
    Ok(())
}

/// Read one length-prefixed JSON frame.
///
/// # Errors
///
/// The peer closed, the frame is larger than [`MAX_FRAME_BYTES`], or the JSON
/// does not match `T`.
pub async fn read_frame<R, T>(reader: &mut R) -> Result<T>
where
    R: AsyncRead + Unpin,
    T: DeserializeOwned,
{
    let mut len = [0_u8; 4];
    reader
        .read_exact(&mut len)
        .await
        .context("read IPC frame length")?;
    let len = u32::from_le_bytes(len) as usize;
    if len > MAX_FRAME_BYTES {
        bail!("IPC frame is {len} bytes; the transport limit is {MAX_FRAME_BYTES}");
    }
    let mut bytes = vec![0_u8; len];
    reader
        .read_exact(&mut bytes)
        .await
        .context("read IPC frame body")?;
    serde_json::from_slice(&bytes).context("decode IPC frame")
}

/// One host-import call from the worker to the host.
///
/// The method name is the `HostApi` method (`docstore_get`, `session_can`, …)
/// and `params` is its JSON-encoded argument object. The host owns the
/// dispatch table and the real database/network; the worker never touches
/// either.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RpcRequest {
    pub method: String,
    pub params: serde_json::Value,
    /// The ambient user of the current guest call, if any. The host binds it
    /// before dispatching so `session`/docstore authorization sees the caller.
    pub user: Option<UserContext>,
}

/// The host's answer to one [`RpcRequest`].
#[derive(Debug, Clone, Serialize, Deserialize)]
pub enum RpcReply {
    Ok(serde_json::Value),
    Err(String),
}

impl RpcReply {
    /// Convert the reply into the typed result the proxy method returns.
    ///
    /// # Errors
    ///
    /// The host rejected the call, or the value cannot be decoded into `T`.
    pub fn into_result<T: DeserializeOwned>(self) -> Result<T> {
        match self {
            Self::Ok(value) => serde_json::from_value(value).context("decode RPC result"),
            Self::Err(message) => Err(anyhow::anyhow!(message)),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn user_from_context_keeps_the_caller_identity() {
        let context = UserContext {
            name: "694c8526-f17f-4bcb-8f08-7fbf0792e9bb".to_string(),
            email: "admin@local".to_string(),
            roles: vec!["System Manager".to_string(), "Desk User".to_string()],
        };
        let user = user_from_context(&context);
        assert_eq!(user.id, context.name, "the document name is the id");
        assert_eq!(user.email, "admin@local", "the address is not the id");
        assert_eq!(user.full_name, "admin@local");
        assert_eq!(user.roles, context.roles);
    }
}
