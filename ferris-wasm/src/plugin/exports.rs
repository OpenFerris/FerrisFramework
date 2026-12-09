//! The guest exports the host calls: describe, requests, events, jobs, streams
//! and UI assets.

use std::sync::Arc;
use std::time::Duration;

use ferris_auth::User;

use super::instance::{Description, Plugin};
use crate::budget::CallKind;
use crate::descriptor::MethodSpec;
use crate::error::{PluginErrorKind, Result as FResult, WasmError};
use crate::host::{Capability, GrantSet, RequestContext};
use crate::host_impl::{RealHostApi, RealHostState};
use crate::{Request, Response, StreamEvent};

/// The route id the host hands to `handle-request` for the app-wide
/// `/plugins/{app}` surface.
///
/// API methods use the reserved `method:<name>` id instead (see
/// [`Plugin::handle_method`]); a declared route passes its own `route.id`.
pub const PLUGIN_ROUTE_ID: &str = "plugins";

/// The largest datagram the runtime forwards into `handle-datagram` (or accepts
/// from it as a reply), in bytes.
///
/// An IP datagram cannot exceed 65 535 bytes, so this is the protocol's own
/// ceiling rather than a policy knob. A transport that hands over more is
/// refused with a typed `validation-failed` **before** the guest runs: a
/// datagram is one atomic message, and truncating it would silently corrupt
/// the protocol the guest implements.
pub const MAX_DATAGRAM_BYTES: usize = 65_535;

/// Accounts a call on an instance for as long as the guard lives.
///
/// The counter is decremented on **every** drop path, including a caller that
/// cancels the future while it is waiting for the instance lock. Pairing
/// `enter`/`leave` by hand leaked the count whenever the future was dropped
/// between them, leaving the instance looking permanently busy.
struct InFlightGuard<'a>(&'a Plugin);

impl Drop for InFlightGuard<'_> {
    fn drop(&mut self) {
        self.0.leave();
    }
}

impl Plugin {
    /// What the app advertises: themes, workspaces, folders and
    /// API methods, as the typed WIT `descriptor` record. Nothing is
    /// parsed from a JSON string by the host anymore.
    ///
    /// A successful description installs the app's **capability grant** (the
    /// declaration intersected with the operator profile, so `platform.grants`
    /// and every import see it) and publishes the cached [`Description`].
    /// DocTypes are not part of this call: durable metadata lives as files
    /// under `plugins/<app>/` and is registered by the host.
    ///
    /// # Errors
    ///
    /// Returns an error when the guest's `describe` export fails or traps.
    pub async fn describe(&self) -> FResult<crate::ferris::framework::descriptor::Descriptor> {
        let described = self
            .invoke(
                "describe",
                CallKind::Describe,
                async |accessor, instance| instance.call_describe(accessor).await,
            )
            .await?;
        self.apply_descriptor(&described).await?;
        Ok(described)
    }

    /// Install an already-read descriptor on **this** instance without
    /// re-entering the guest.
    ///
    /// The pool describes the app once and applies the answer here: every
    /// instance must enforce the same grants, subscriptions, secret keys and
    /// network surface, but only one of them has to run the guest's
    /// `describe()`.
    ///
    /// # Errors
    ///
    /// The declaration asks for `threads` the engine/operator did not approve,
    /// an `overrides` method lacks the capability, or a declared route id is
    /// reserved by the host.
    pub(crate) async fn apply_descriptor(
        &self,
        described: &crate::ferris::framework::descriptor::Descriptor,
    ) -> FResult<()> {
        self.install_grants(described).await?;
        let methods = described
            .methods()
            .into_iter()
            .map(MethodSpec::from)
            .collect();
        *self.described.write() = Some(Arc::new(Description {
            descriptor: Arc::new(described.clone()),
            methods,
        }));
        Ok(())
    }

    /// The typed descriptor of the component that is running, from the cache.
    ///
    /// Calls the guest's `describe` once when nothing has been published yet; a
    /// hot reload is a fresh [`Plugin`], so it describes itself again rather
    /// than inheriting the replaced component's answer.
    ///
    /// # Errors
    ///
    /// Returns an error when the guest's `describe` export fails or traps.
    pub async fn descriptor(
        &self,
    ) -> FResult<Arc<crate::ferris::framework::descriptor::Descriptor>> {
        Ok(Arc::clone(&self.description().await?.descriptor))
    }

    /// The API methods the app declared, from the same cache as
    /// [`Self::descriptor`].
    ///
    /// # Errors
    ///
    /// Returns an error when the guest's `describe` export fails or traps.
    pub async fn methods_cached(&self) -> FResult<Arc<[MethodSpec]>> {
        Ok(Arc::clone(&self.description().await?.methods))
    }

    /// The cached description, describing the guest first if necessary.
    async fn description(&self) -> FResult<Arc<Description>> {
        if let Some(cached) = self.described.read().as_ref() {
            return Ok(Arc::clone(cached));
        }
        self.describe().await?;
        self.described.read().as_ref().map_or_else(
            || {
                // `describe()` publishes on every success; reaching this means
                // an internal invariant broke, and inventing an empty
                // descriptor would silently drop the app's surface.
                Err(WasmError::Instantiate {
                    name: self.name.clone(),
                    source: wasmtime::Error::msg(
                        "describe() returned without publishing a description",
                    ),
                })
            },
            |cached| Ok(Arc::clone(cached)),
        )
    }

    /// Install the grant the app's declaration earns under the operator
    /// profile, and keep the declared network surface for the router.
    ///
    /// Idempotent: a reload re-installs both from the component that is
    /// actually running.
    ///
    /// # Errors
    ///
    /// An app that declares an `overrides` method without the `overrides`
    /// capability is refused here, before any route or method is published: a
    /// declaration that would silently do nothing is a load failure, like an
    /// unknown capability.
    async fn install_grants(
        &self,
        described: &crate::ferris::framework::descriptor::Descriptor,
    ) -> FResult<()> {
        let channels: std::collections::BTreeSet<String> = described
            .subscriptions()
            .into_iter()
            .map(str::to_string)
            .collect();
        let subscriptions = (!channels.is_empty()).then_some(channels);
        let secret_keys = described
            .config()
            .into_iter()
            .filter(|item| item.value_type == "secret")
            .map(|item| item.key.clone())
            .collect();
        let mut store = self.store.lock().await;
        // A shared-memory artifact is only allowed to stay published when the
        // descriptor asks for `threads` **and** the operator approved it. The
        // engine was already chosen from the scan, so this is the capability
        // half of the same decision, made after the guest has run.
        let declared_threads = super::threads::descriptor_declares_threads(described);
        let approved_threads = store
            .data()
            .approved_grants()
            .is_some_and(|grants| grants.allows_capability(Capability::Threads.name()));
        super::threads::enforce_descriptor(
            &self.name,
            self.requires_threads,
            declared_threads,
            approved_threads,
        )?;
        // `threads` has no import to gate: its grant is only meaningful when
        // the engine actually enabled the proposal, so an app on a
        // threads-disabled engine does not get a capability it could never use
        // (the WIT contract says `grants` reports it "when the engine
        // supports it").
        let threads_supported = store.data().threads_supported();
        let declared = described
            .capabilities
            .iter()
            .map(|capability| Capability::from_wit(*capability))
            .filter(|capability| *capability != Capability::Threads || threads_supported);
        store
            .data_mut()
            .set_grants(GrantSet::for_declaration(declared));
        store.data_mut().set_subscriptions(subscriptions);
        store.data_mut().set_secret_config_keys(secret_keys);
        // From here on the declaration is enforcement: an empty channel set
        // means "no channels", not "not described yet" (fail-open).
        store.data_mut().mark_described();
        let grants = store.data().grant_set().clone();
        drop(store);

        if !grants.contains(Capability::Overrides)
            && described.methods().iter().any(|method| method.overrides)
        {
            return Err(WasmError::Instantiate {
                name: self.name.clone(),
                source: wasmtime::Error::msg(format!(
                    "app `{}` declares an `overrides` method without the `overrides` capability",
                    self.name
                )),
            });
        }
        // `virtual-call` is the host's dispatch id for a Virtual DocType and
        // `virtual-field` the one for a Virtual DocField. The lifecycle ids are
        // the host's install/migrate/uninstall hooks. An app route with any of
        // them would receive synthetic calls and its own requests under one
        // label, so the collision fails the load instead of being resolved by
        // guessing.
        for (reserved, purpose) in [
            (super::VIRTUAL_ROUTE_ID, "Virtual DocTypes"),
            (super::VIRTUAL_FIELD_ROUTE_ID, "Virtual DocFields"),
            (super::VIRTUAL_FIELDS_ROUTE_ID, "Virtual DocField batches"),
            (super::APP_INSTALL_ROUTE_ID, "the install lifecycle hook"),
            (super::APP_MIGRATE_ROUTE_ID, "the migrate lifecycle hook"),
            (
                super::APP_UNINSTALL_ROUTE_ID,
                "the uninstall lifecycle hook",
            ),
        ] {
            if described.routes().iter().any(|route| route.id == reserved) {
                return Err(WasmError::Instantiate {
                    name: self.name.clone(),
                    source: wasmtime::Error::msg(format!(
                        "route id `{reserved}` is reserved by the host for {purpose}"
                    )),
                });
            }
        }

        *self.network.write() = Some(crate::descriptor::NetworkSpec::from(described));
        Ok(())
    }

    /// Route an HTTP request into the app under the app-wide `/plugins/{app}`
    /// route id (the app-wide entry point, for callers without a route
    /// ids).
    ///
    /// This is the compatibility wrapper: it clones `req` once and delegates to
    /// [`Self::handle_request_owned`]. Hot callers that already own the request
    /// should use the owned entry point so the body is moved, not copied.
    ///
    /// # Errors
    ///
    /// Returns an error when the guest rejects the request or traps.
    pub async fn handle_request(&self, req: &Request) -> FResult<Response> {
        self.handle_request_owned(req.clone()).await
    }

    /// [`Self::handle_request`] taking ownership of the request, so it is moved
    /// into the guest call instead of cloned.
    ///
    /// # Errors
    ///
    /// Returns an error when the guest rejects the request or traps.
    pub async fn handle_request_owned(&self, req: Request) -> FResult<Response> {
        self.handle_request_for_route_owned(PLUGIN_ROUTE_ID, req, None)
            .await
    }

    /// Route an HTTP request into the app, bound to `user` as the ambient
    /// identity for the duration of the call, under the app-wide route id.
    ///
    /// Compatibility wrapper over [`Self::handle_request_as_owned`]: it clones
    /// the request once.
    ///
    /// # Errors
    ///
    /// Returns an error when the guest rejects the request or traps.
    pub async fn handle_request_as(&self, req: &Request, user: Option<User>) -> FResult<Response> {
        self.handle_request_as_owned(req.clone(), user).await
    }

    /// [`Self::handle_request_as`] taking ownership of the request.
    ///
    /// # Errors
    ///
    /// Returns an error when the guest rejects the request or traps.
    pub async fn handle_request_as_owned(
        &self,
        req: Request,
        user: Option<User>,
    ) -> FResult<Response> {
        self.handle_request_for_route_owned(PLUGIN_ROUTE_ID, req, user)
            .await
    }

    /// Route an HTTP request into the app naming the matched route.
    ///
    /// `route-id` lets one export serve every endpoint without the
    /// guest re-deriving which route the host picked. `route_id` is the
    /// declared `route.id`, [`PLUGIN_ROUTE_ID`] for the app-wide prefix, or
    /// `method:<name>` for a declared API method.
    ///
    /// The ambient identity is set and cleared while the instance lock is
    /// held, so a concurrent request can never observe another caller's
    /// identity. When the request carries a verified `client-identity` and no
    /// user, the boundary binds the device's fail-closed service principal
    /// (`cert:<fingerprint>`, no roles) instead of opting into a global
    /// anonymous bypass: the engine still applies `DocPerm`/`Everyone`. A
    /// certificate with no fingerprint/CN binds nothing and is denied. See
    /// `RealHostApi::certificate_service_user`.
    ///
    /// Compatibility wrapper over [`Self::handle_request_for_route_owned`]: it
    /// clones the request once.
    ///
    /// # Errors
    ///
    /// Returns an error when the guest rejects the request or traps.
    pub async fn handle_request_for_route(
        &self,
        route_id: &str,
        req: &Request,
        user: Option<User>,
    ) -> FResult<Response> {
        self.handle_request_for_route_owned(route_id, req.clone(), user)
            .await
    }

    /// [`Self::handle_request_for_route`] taking ownership of the request, so
    /// its body is moved into the guest call instead of cloned.
    ///
    /// This is the hot path: the server projects the inbound body into a
    /// [`Request`] once and hands that value down. The certificate-derived
    /// service principal, the bound user and the request context are computed
    /// here, before the request is moved into the call.
    ///
    /// Both bodies cross the component boundary as `stream<u8>`
    /// (see `super::stream`): the request buffer becomes a producer, and the
    /// guest's reply stream is **drained** into the returned [`Response`] while
    /// this call still holds the instance. The drain is bounded by
    /// [`crate::RuntimeConfig::max_response_bytes`] and
    /// [`crate::RuntimeConfig::response_stream_timeout_ms`], so the returned
    /// body is buffered, never forwarded to the client as a live stream.
    ///
    /// # Errors
    ///
    /// Returns an error when the guest rejects the request or traps.
    pub async fn handle_request_for_route_owned(
        &self,
        route_id: &str,
        req: Request,
        user: Option<User>,
    ) -> FResult<Response> {
        self.handle_request_with_wait_owned(route_id, req, user, None, CallKind::Http)
            .await
    }

    /// [`Self::handle_request_for_route_owned`] with an optional bound on how
    /// long it waits for the instance lock.
    ///
    /// Only the Virtual `DocType` bridge passes a bound (`virtual-call`): the
    /// instance serializes its calls, and a cycle between two apps that read
    /// each other's virtual `DocType`s must answer a retryable timeout instead
    /// of parking a worker forever.
    pub(super) async fn handle_request_with_wait_owned(
        &self,
        route_id: &str,
        req: Request,
        user: Option<User>,
        wait: Option<std::time::Duration>,
        kind: CallKind,
    ) -> FResult<Response> {
        // A verified client certificate with no session authenticates a
        // *device*, not a user. Bind the service principal derived from the
        // certificate facts; a real session user always wins over it.
        let certificate_service = user.is_none() && req.client_identity.is_some();
        let user = user.or_else(|| {
            req.client_identity.as_ref().and_then(|identity| {
                RealHostApi::certificate_service_user(
                    &identity.fingerprint,
                    identity.common_name.as_deref(),
                )
            })
        });
        // The request's own facts feed `platform.context`: the correlation id
        // it carried, and the locale/timezone it asked for. The host
        // configured the site; a header cannot choose it.
        let context = RequestContext::from_headers(&req.headers);
        let route_id = route_id.to_string();
        let stream_limits = self.stream_limits;
        let call = async move |accessor: &wasmtime::component::Accessor<RealHostState>,
                               instance: &crate::FerrisApp| {
            accessor.with(|mut access| {
                let api = access.get().api();
                api.set_current_user(user);
                api.set_certificate_service(certificate_service);
                api.set_request_context(Some(context));
            });
            // `call_in` resets the ambient scope when the call ends, so no
            // stale identity, service mode or request id survives. The owned
            // `req` is moved across the boundary, never copied: its bytes
            // become the guest's `stream<u8>` producer.
            let request = super::stream::lower_request(accessor, req)?;
            let response = instance
                .call_handle_request(accessor, route_id, request)
                .await?;
            match response {
                // The guest's body is a `stream<u8>` that belongs to this store:
                // drain it inside the same concurrent pass, before `call_in`
                // releases the instance lock. The drain is bounded by
                // `max_response_bytes` and `response_stream_timeout_ms`; a body
                // over the cap or a stream that never completes fails the call
                // (and poisons the instance) instead of returning a truncated
                // `200` or parking the worker.
                Ok(response) => Ok(Ok(super::stream::drain_response(
                    accessor,
                    response,
                    stream_limits,
                )
                .await?)),
                Err(error) => Ok(Err(error)),
            }
        };
        self.invoke_bounded("handle-request", kind, wait, call)
            .await
    }

    /// Route a declared API method into `handle-request` under the reserved
    /// `method:<name>` route id, authorized as `user`.
    ///
    /// Compatibility wrapper over [`Self::handle_method_owned`]: it clones the
    /// request once.
    ///
    /// # Errors
    ///
    /// Returns an error when the guest rejects the request or traps.
    pub async fn handle_method(
        &self,
        method: &str,
        req: &Request,
        user: Option<User>,
    ) -> FResult<Response> {
        self.handle_method_owned(method, req.clone(), user).await
    }

    /// [`Self::handle_method`] taking ownership of the request.
    ///
    /// # Errors
    ///
    /// Returns an error when the guest rejects the request or traps.
    pub async fn handle_method_owned(
        &self,
        method: &str,
        req: Request,
        user: Option<User>,
    ) -> FResult<Response> {
        self.handle_request_for_route_owned(&format!("method:{method}"), req, user)
            .await
    }

    /// Forward a `DocType` lifecycle event to the plugin.
    ///
    /// # Errors
    ///
    /// Returns an error when the guest's `doctype_event` export fails or traps.
    pub async fn on_doctype_event(
        &self,
        event: &str,
        doctype: &str,
        name: &str,
        data: &str,
        user: Option<User>,
    ) -> FResult<()> {
        self.invoke(
            "doctype-event",
            CallKind::Lifecycle,
            async |accessor, instance| {
                accessor.with(|mut access| access.get().api().set_current_user(user));
                instance
                    .call_doctype_event(
                        accessor,
                        event.to_string(),
                        doctype.to_string(),
                        name.to_string(),
                        data.to_string(),
                    )
                    .await
            },
        )
        .await
    }

    /// Forward a lifecycle event, but only if the instance is idle.
    ///
    /// `Ok(None)` means the instance is mid-call (a `handle_request` on this
    /// thread already holds the store, or another thread is dispatching); a wasm
    /// instance cannot re-enter itself, so the event is dropped instead of
    /// deadlocking on the store lock.
    ///
    /// # Errors
    ///
    /// Returns an error when the guest's `doctype_event` export fails or traps.
    pub async fn try_on_doctype_event(
        &self,
        event: &str,
        doctype: &str,
        name: &str,
        data: &str,
        user: Option<User>,
    ) -> FResult<Option<()>> {
        // Count the call as in-flight even before the try-lock: an idle test
        // that then blocks on the lock is exactly the misprediction the pool's
        // least-busy selection is meant to avoid. The guard guarantees the
        // matching `leave` on the early return and on cancellation.
        self.enter();
        let _in_flight = InFlightGuard(self);
        let budget = self.budgets.for_kind(CallKind::Lifecycle);
        let Ok(mut guard) = self.store.try_lock() else {
            return Ok(None);
        };
        // This path takes the instance lock directly instead of going through
        // `invoke`, so it arms the deadline and the re-entry flag itself.
        let outcome = self
            .call_in(
                &mut guard,
                "doctype-event",
                budget,
                async |accessor, instance| {
                    accessor.with(|mut access| access.get().api().set_current_user(user));
                    instance
                        .call_doctype_event(
                            accessor,
                            event.to_string(),
                            doctype.to_string(),
                            name.to_string(),
                            data.to_string(),
                        )
                        .await
                },
            )
            .await;
        outcome.map(Some)
    }

    /// Run one background job in the plugin's `handle-job` export, bound to
    /// `user` as the ambient identity for the duration of the call (`None` is
    /// anonymous — the current dev-mode default).
    ///
    /// The app worker claims a queued job and routes it here carrying its
    /// `job-type` and the JSON `payload`; the returned string is the job's
    /// result. This is the entry point that lets a cron schedule re-enter the
    /// guest.
    ///
    /// The epoch deadline is the operator's `job_call_budget_ms`, narrowed by
    /// `timeout` (the job row's own `timeout`). A row that allows 300 s cannot
    /// buy the guest more than the operator's ceiling; a row with 2 s is cut at
    /// 2 s even when the ceiling is larger.
    ///
    /// # Errors
    ///
    /// Returns an error when the guest's `handle-job` export fails, traps, or
    /// outlives its budget ([`crate::WasmError::Timeout`]).
    pub async fn on_job(
        &self,
        job_type: &str,
        payload: &str,
        user: Option<User>,
        timeout: Option<Duration>,
        job_id: Option<&str>,
    ) -> FResult<String> {
        // A job is not an HTTP request: `platform.context` carries the claimed
        // job's id (so the guest can correlate its lines with the job row) and
        // no `request-id` (`call_in` cleared the previous call's context).
        let context = job_id.map(crate::host::RequestContext::for_job);
        self.invoke_with_budget(
            "handle-job",
            self.budgets.for_job(timeout),
            async |accessor, instance| {
                accessor.with(|mut access| {
                    let api = access.get().api();
                    api.set_current_user(user);
                    api.set_request_context(context);
                });
                instance
                    .call_handle_job(accessor, job_type.to_string(), payload.to_string())
                    .await
            },
        )
        .await
    }

    /// Forward one chunk of a live stream (`WebSocket`, `gRPC`, TCP…)
    /// to the plugin's `handle-stream` export. **Chunks are data only** in
    /// Open and close arrive through
    /// [`on_stream_event`](Self::on_stream_event), so an empty chunk is a
    /// legitimate frame. Returns the bytes to relay back on the connection (an
    /// empty reply is an ack/drop).
    ///
    /// # Errors
    ///
    /// Returns an error when the guest's `handle-stream` export fails or traps.
    pub async fn handle_stream(&self, stream_id: &str, chunk: &[u8]) -> FResult<Vec<u8>> {
        self.handle_stream_as(stream_id, chunk, None).await
    }

    /// Forward one frame of a live stream, bound to `user` as the ambient
    /// identity for the duration of the call.
    ///
    /// # Errors
    ///
    /// Returns an error when the guest's `handle-stream` export fails or traps.
    pub async fn handle_stream_as(
        &self,
        stream_id: &str,
        chunk: &[u8],
        user: Option<User>,
    ) -> FResult<Vec<u8>> {
        self.invoke(
            "handle-stream",
            CallKind::Http,
            async |accessor, instance| {
                // A stream opened over mutual TLS may carry no session, only the
                // connection's verified certificate. Bind the certificate's
                // fail-closed service principal so the guest's docstore reads run
                // under ordinary policy (DocPerm/Everyone) rather than a global
                // anonymous bypass. A real session user always wins.
                accessor.with(|mut access| {
                    let api = access.get().api();
                    let identity = api.stream_client_identity(stream_id);
                    let certificate_service = user.is_none() && identity.is_some();
                    let user = user.or_else(|| {
                        identity.as_ref().and_then(|identity| {
                            RealHostApi::certificate_service_user(
                                &identity.fingerprint,
                                identity.common_name.as_deref(),
                            )
                        })
                    });
                    api.set_current_user(user);
                    // The request context, certificate mode and any previous
                    // identity were cleared by `call_in` before this closure ran.
                    api.set_certificate_service(certificate_service);
                    // Count the frame before the guest sees it, so `streams::info`
                    // reports `bytes-received` including the current chunk.
                    api.stream_received(stream_id, chunk.len());
                });
                instance
                    .call_handle_stream(accessor, stream_id.to_string(), chunk.to_vec())
                    .await
            },
        )
        .await
    }

    /// Forward one inbound datagram from a UDP socket, a raw socket or an
    /// ICMP socket to the plugin's `handle-datagram` export, and return the
    /// bytes of one datagram to send back to the same peer (empty drops it).
    ///
    /// `stream-id` is the **socket** the datagram arrived on, not a peer
    /// connection; `peer` is the sender (`"address:port"` for UDP, a bare
    /// address for raw and ICMP). A datagram is one atomic message: the runtime
    /// refuses anything above [`MAX_DATAGRAM_BYTES`] instead of truncating it,
    /// and the same bound applies to the reply.
    ///
    /// # Errors
    ///
    /// Returns an error when the datagram exceeds the bound, the app holds
    /// neither `udp` nor `raw-sockets`, or the guest's `handle-datagram`
    /// export fails or traps.
    pub async fn handle_datagram(
        &self,
        stream_id: &str,
        data: &[u8],
        peer: &str,
    ) -> FResult<Vec<u8>> {
        self.handle_datagram_as(stream_id, data, peer, None).await
    }

    /// Like [`handle_datagram`](Self::handle_datagram), bound to `user` as the
    /// ambient identity for the duration of the call.
    ///
    /// # Errors
    ///
    /// Same as [`handle_datagram`](Self::handle_datagram).
    pub async fn handle_datagram_as(
        &self,
        stream_id: &str,
        data: &[u8],
        peer: &str,
        user: Option<User>,
    ) -> FResult<Vec<u8>> {
        // The socket exists only because the app declared `udp` or
        // `raw-sockets`; re-check at dispatch so a grant replaced by a reload
        // cannot keep feeding a surface the app no longer holds.
        let grants = self.grants().await;
        if !grants.contains(Capability::Udp) && !grants.contains(Capability::RawSockets) {
            return Err(WasmError::PluginError {
                name: self.name.clone(),
                call: "handle-datagram",
                kind: PluginErrorKind::PermissionDenied,
                message: "handle-datagram needs the `udp` or `raw-sockets` capability".to_string(),
            });
        }
        if data.len() > MAX_DATAGRAM_BYTES {
            return Err(oversized_datagram(&self.name, "received", data.len()));
        }
        let reply = self
            .invoke(
                "handle-datagram",
                CallKind::Http,
                async |accessor, instance| {
                    // A datagram socket opened over mutual TLS may carry no session,
                    // only the connection's verified certificate; the guest may read
                    // the docstore from this export, so it gets the same certificate
                    // service principal as `handle_stream_as`.
                    accessor.with(|mut access| {
                        let api = access.get().api();
                        let identity = api.stream_client_identity(stream_id);
                        let certificate_service = user.is_none() && identity.is_some();
                        let user = user.or_else(|| {
                            identity.as_ref().and_then(|identity| {
                                RealHostApi::certificate_service_user(
                                    &identity.fingerprint,
                                    identity.common_name.as_deref(),
                                )
                            })
                        });
                        api.set_current_user(user);
                        api.set_certificate_service(certificate_service);
                        // Count the datagram before the guest sees it, so
                        // `streams::info` reports `bytes-received` including this one.
                        api.stream_received(stream_id, data.len());
                    });
                    instance
                        .call_handle_datagram(
                            accessor,
                            stream_id.to_string(),
                            data.to_vec(),
                            peer.to_string(),
                        )
                        .await
                },
            )
            .await?;
        if reply.len() > MAX_DATAGRAM_BYTES {
            return Err(oversized_datagram(&self.name, "reply", reply.len()));
        }
        Ok(reply)
    }

    /// Deliver one lifecycle event (`opened`, `closed`, `error`) of a live
    /// stream to the plugin's `handle-stream-event` export.
    ///
    /// Lifecycle is split out of `handle-stream`: per-connection state is
    /// created on `opened` and released on `closed`, and no cleanup is inferred
    /// from a chunk. The event is delivered exactly once per stream and in
    /// order — the caller (the transport) owns that ordering.
    ///
    /// # Errors
    ///
    /// Returns an error when the guest's `handle-stream-event` export fails or
    /// traps.
    pub async fn on_stream_event(&self, stream_id: &str, event: StreamEvent) -> FResult<()> {
        self.on_stream_event_as(stream_id, event, None).await
    }

    /// Like [`on_stream_event`](Self::on_stream_event), bound to `user` as the
    /// ambient identity for the duration of the call.
    ///
    /// # Errors
    ///
    /// Returns an error when the guest's `handle-stream-event` export fails or
    /// traps.
    pub async fn on_stream_event_as(
        &self,
        stream_id: &str,
        event: StreamEvent,
        user: Option<User>,
    ) -> FResult<()> {
        self.invoke(
            "handle-stream-event",
            CallKind::Http,
            async |accessor, instance| {
                // A lifecycle event may carry per-connection work that reads the
                // docstore (releasing state on `closed`, for instance), so it binds
                // the same certificate service principal as `handle_stream_as`.
                accessor.with(|mut access| {
                    let api = access.get().api();
                    let identity = api.stream_client_identity(stream_id);
                    let certificate_service = user.is_none() && identity.is_some();
                    let user = user.or_else(|| {
                        identity.as_ref().and_then(|identity| {
                            RealHostApi::certificate_service_user(
                                &identity.fingerprint,
                                identity.common_name.as_deref(),
                            )
                        })
                    });
                    api.set_current_user(user);
                    api.set_certificate_service(certificate_service);
                });
                instance
                    .call_handle_stream_event(accessor, stream_id.to_string(), event)
                    .await
            },
        )
        .await
    }

    /// Serve one UI asset to the Desk: ask the plugin's `ui-asset` export for
    /// the raw bytes of `path` (script, stylesheet, image, …). The host relays
    /// them at `/plugins/{name}/asset/{path}`.
    ///
    /// # Errors
    ///
    /// Returns an error when the guest's `ui-asset` export fails or traps.
    pub async fn ui_asset(&self, path: &str) -> FResult<Vec<u8>> {
        self.invoke("ui-asset", CallKind::Http, async |accessor, instance| {
            instance.call_ui_asset(accessor, path.to_string()).await
        })
        .await
    }

    /// SSR markup for a widget: ask the plugin's `ui-widget` export to render
    /// the definition `widget` with `params` as HTML (the Desk prints it
    /// before the custom element hydrates). Served at
    /// `/plugins/{name}/widget/{widget}?params=…`.
    ///
    /// # Errors
    ///
    /// Returns an error when the guest's `ui-widget` export fails or traps.
    pub async fn ui_widget(&self, widget: &str, params: &[(String, String)]) -> FResult<String> {
        self.ui_widget_as(widget, params, None).await
    }

    /// Like [`ui_widget`](Self::ui_widget), but bound to `user` as the ambient
    /// identity: the SSR markup is authorized as the real caller, so a widget
    /// that reads documents renders the same rows the user will see live
    /// (`None` is anonymous).
    ///
    /// # Errors
    ///
    /// Returns an error when the guest's `ui-widget` export fails or traps.
    pub async fn ui_widget_as(
        &self,
        widget: &str,
        params: &[(String, String)],
        user: Option<User>,
    ) -> FResult<String> {
        self.invoke("ui-widget", CallKind::Http, async |accessor, instance| {
            accessor.with(|mut access| access.get().api().set_current_user(user));
            instance
                .call_ui_widget(accessor, widget.to_string(), params.to_vec())
                .await
        })
        .await
    }
}

/// The typed refusal of a datagram above [`MAX_DATAGRAM_BYTES`].
///
/// Truncation is not an option: a datagram is one message, and a guest
/// reassembling a truncated one would answer a protocol frame it never fully
/// received.
fn oversized_datagram(name: &str, direction: &str, len: usize) -> WasmError {
    WasmError::PluginError {
        name: name.to_string(),
        call: "handle-datagram",
        kind: PluginErrorKind::ValidationFailed,
        message: format!(
            "{direction} datagram of {len} bytes exceeds the {MAX_DATAGRAM_BYTES}-byte limit"
        ),
    }
}
