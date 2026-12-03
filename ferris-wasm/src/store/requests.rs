//! Request, stream, job and UI-asset entry points into a registered app.

use anyhow::Result;
use std::time::Instant;
use tracing::{info, warn};

use crate::error::Result as FResult;
use ferris_auth::User;
use ferris_auth::user_store::UserStore;

use super::registry::PluginStore;
use crate::{Request, Response, StreamEvent, StreamInfo};

impl PluginStore {
    /// Forward an HTTP request to the loaded plugin (dev-only route), checking
    /// the requested name matches the loaded plugin.
    ///
    /// Route an HTTP request into the app. Returns the full response
    /// (status, headers, body bytes).
    ///
    /// # Errors
    ///
    /// Returns an error when no plugin is loaded, the requested name does not
    /// match the loaded plugin, or the guest rejects the request.
    pub async fn handle_request(&self, name: &str, req: &Request) -> Result<Response> {
        self.handle_request_owned(name, req.clone()).await
    }

    /// [`handle_request`](Self::handle_request) taking ownership of the
    /// request, so the body is moved into the guest call instead of cloned.
    ///
    /// # Errors
    ///
    /// Returns an error when no plugin is loaded, the requested name does not
    /// match the loaded plugin, or the guest rejects the request.
    pub async fn handle_request_owned(&self, name: &str, req: Request) -> Result<Response> {
        self.handle_request_as_owned(name, req, None).await
    }

    /// Like [`handle_request`](Self::handle_request), but binds `user` as the
    /// ambient identity for the call, so the plugin's `session` imports report
    /// the caller instead of a guest. `None` is anonymous — the previous
    /// dev-mode behaviour. The identity is scoped to the call by
    /// [`crate::Plugin::handle_request_for_route`].
    ///
    /// Compatibility wrapper over [`Self::handle_request_as_owned`]: it clones
    /// the request once.
    ///
    /// # Errors
    ///
    /// Returns an error when no plugin is loaded, the requested name does not
    /// match the loaded plugin, or the guest rejects the request.
    pub async fn handle_request_as(
        &self,
        name: &str,
        req: &Request,
        user: Option<User>,
    ) -> Result<Response> {
        self.handle_request_as_owned(name, req.clone(), user).await
    }

    /// [`handle_request_as`](Self::handle_request_as) taking ownership of the
    /// request.
    ///
    /// # Errors
    ///
    /// Returns an error when no plugin is loaded, the requested name does not
    /// match the loaded plugin, or the guest rejects the request.
    pub async fn handle_request_as_owned(
        &self,
        name: &str,
        req: Request,
        user: Option<User>,
    ) -> Result<Response> {
        self.handle_request_for_route_owned(name, crate::PLUGIN_ROUTE_ID, req, user)
            .await
    }

    /// Route an HTTP request into the app naming the matched route, so the
    /// guest receives the `route-id` (`route.id`, `plugins` for the
    /// app-wide prefix, or `method:<name>`).
    ///
    /// Compatibility wrapper over [`Self::handle_request_for_route_owned`]: it
    /// clones the request once.
    ///
    /// # Errors
    ///
    /// Returns an error when no plugin is loaded, the requested name does not
    /// match the loaded plugin, or the guest rejects the request.
    pub async fn handle_request_for_route(
        &self,
        name: &str,
        route_id: &str,
        req: &Request,
        user: Option<User>,
    ) -> Result<Response> {
        self.handle_request_for_route_owned(name, route_id, req.clone(), user)
            .await
    }

    /// [`handle_request_for_route`](Self::handle_request_for_route) taking
    /// ownership of the request, so its body is moved into the guest call
    /// instead of cloned.
    ///
    /// # Errors
    ///
    /// Returns an error when no plugin is loaded, the requested name does not
    /// match the loaded plugin, or the guest rejects the request.
    pub async fn handle_request_for_route_owned(
        &self,
        name: &str,
        route_id: &str,
        req: Request,
        user: Option<User>,
    ) -> Result<Response> {
        let Some(plugin) = self.get(name) else {
            warn!(requested = %name, "plugin request refused: no app is registered under that name");
            anyhow::bail!("plugin `{name}` is not loaded");
        };
        let res = plugin
            .handle_request_for_route_owned(route_id, req, user)
            .await;
        self.guard_trap(res, name)
            .await
            .map_err(anyhow::Error::from)
    }

    /// Route a declared API method into the loaded app's `handle-request` under
    /// the reserved `method:<name>` route id.
    ///
    /// Compatibility wrapper over [`Self::handle_method_owned`]: it clones the
    /// request once.
    ///
    /// # Errors
    ///
    /// Returns an error when no plugin is loaded, the requested name does not
    /// match the loaded plugin, or the guest rejects the request.
    pub async fn handle_method(
        &self,
        name: &str,
        method: &str,
        req: &Request,
        user: Option<User>,
    ) -> Result<Response> {
        self.handle_method_owned(name, method, req.clone(), user)
            .await
    }

    /// [`handle_method`](Self::handle_method) taking ownership of the request.
    ///
    /// # Errors
    ///
    /// Returns an error when no plugin is loaded, the requested name does not
    /// match the loaded plugin, or the guest rejects the request.
    pub async fn handle_method_owned(
        &self,
        name: &str,
        method: &str,
        req: Request,
        user: Option<User>,
    ) -> Result<Response> {
        let Some(plugin) = self.get(name) else {
            anyhow::bail!("plugin `{name}` is not loaded");
        };
        let res = plugin.handle_method_owned(method, req, user).await;
        self.guard_trap(res, name)
            .await
            .map_err(anyhow::Error::from)
    }

    /// Ask the loaded app to run one lifecycle hook under the reserved
    /// `app-install`/`app-migrate`/`app-uninstall` id.
    ///
    /// `Ok(None)` means the app does not declare the hook (it answered `404` or
    /// the typed `not-found`); callers treat that as success. Any other answer
    /// is returned verbatim so the command can fail with the guest's status and
    /// message.
    ///
    /// # Errors
    ///
    /// Returns an error when no plugin is loaded, the requested name does not
    /// match the loaded plugin, or the guest traps/rejects the call.
    pub async fn lifecycle_hook(
        &self,
        name: &str,
        hook: crate::LifecycleHook,
        from_version: Option<&str>,
        to_version: Option<&str>,
        user: Option<User>,
    ) -> Result<Option<Response>> {
        self.lifecycle_hook_for(name, name, hook, from_version, to_version, user)
            .await
    }

    /// Like [`lifecycle_hook`](Self::lifecycle_hook), but the instance may be
    /// registered under a different name than the app the envelope names.
    ///
    /// The global catalogue keeps `world/` beside the component, so its
    /// throwaway store mounts that directory as the instance `world` while the
    /// hook still reports the app's real name. Site and legacy callers use the
    /// same name for both and need not know this exists.
    ///
    /// # Errors
    ///
    /// Returns an error when no plugin is loaded under `store_name`, or the
    /// guest traps/rejects the call.
    pub async fn lifecycle_hook_for(
        &self,
        store_name: &str,
        app: &str,
        hook: crate::LifecycleHook,
        from_version: Option<&str>,
        to_version: Option<&str>,
        user: Option<User>,
    ) -> Result<Option<Response>> {
        let Some(plugin) = self.get(store_name) else {
            anyhow::bail!("plugin `{store_name}` is not loaded");
        };
        let res = plugin
            .lifecycle_hook(hook, app, from_version, to_version, user)
            .await;
        self.guard_trap(res, store_name)
            .await
            .map_err(anyhow::Error::from)
    }

    /// Announce a live stream (an accepted raw WebSocket, a gRPC/TCP
    /// connection the host forwards) to the loaded plugin, so its `streams::info`
    /// import sees the transport metadata. The requested name must match the
    /// loaded plugin.
    ///
    /// # Errors
    ///
    /// Returns an error when no plugin is loaded or the requested name does
    /// not match the loaded plugin.
    pub async fn register_stream(
        &self,
        name: &str,
        stream_id: &str,
        info: StreamInfo,
    ) -> Result<()> {
        let Some(plugin) = self.get(name) else {
            anyhow::bail!("plugin `{name}` is not loaded");
        };
        plugin.register_stream(stream_id, info).await;
        Ok(())
    }

    /// Forget a closed stream. EOF is *not* delivered here: the caller sends an
    /// empty chunk to `handle_stream` first, then unregisters, so the plugin
    /// observes the close in the order the connection actually closed.
    ///
    /// # Errors
    ///
    /// Returns an error when no plugin is loaded or the requested name does
    /// not match the loaded plugin.
    pub async fn unregister_stream(&self, name: &str, stream_id: &str) -> Result<()> {
        let Some(plugin) = self.get(name) else {
            anyhow::bail!("plugin `{name}` is not loaded");
        };
        plugin.unregister_stream(stream_id).await;
        Ok(())
    }

    /// Forward one chunk of a live stream to the loaded plugin's
    /// `handle-stream` export and return the bytes to relay back (empty =
    /// ack/drop). Chunks are data only: open/close travel through
    /// [`handle_stream_event`](Self::handle_stream_event).
    ///
    /// # Errors
    ///
    /// Returns an error when no plugin is loaded, the requested name does not
    /// match the loaded plugin, or the guest rejects the chunk.
    pub async fn handle_stream(
        &self,
        name: &str,
        stream_id: &str,
        chunk: &[u8],
    ) -> Result<Vec<u8>> {
        self.handle_stream_as(name, stream_id, chunk, None).await
    }

    /// Like [`handle_stream`](Self::handle_stream), but binds `user` as the
    /// ambient identity for the call.
    ///
    /// # Errors
    ///
    /// Returns an error when no plugin is loaded, the requested name does not
    /// match the loaded plugin, or the guest rejects the chunk.
    pub async fn handle_stream_as(
        &self,
        name: &str,
        stream_id: &str,
        chunk: &[u8],
        user: Option<User>,
    ) -> Result<Vec<u8>> {
        let Some(plugin) = self.get(name) else {
            anyhow::bail!("plugin `{name}` is not loaded");
        };
        let res = plugin.handle_stream_as(stream_id, chunk, user).await;
        self.guard_trap(res, name)
            .await
            .map_err(anyhow::Error::from)
    }

    /// Forward one inbound datagram from a UDP, raw or ICMP socket to the
    /// loaded plugin's `handle-datagram` export and return the bytes to send
    /// back to `peer` (empty drops the datagram). `stream_id` is the socket,
    /// not a peer connection; `peer` is the sender.
    ///
    /// # Errors
    ///
    /// Returns an error when no plugin is loaded, the requested name does not
    /// match the loaded plugin, or the guest rejects the datagram.
    pub async fn handle_datagram(
        &self,
        name: &str,
        stream_id: &str,
        data: &[u8],
        peer: &str,
    ) -> Result<Vec<u8>> {
        self.handle_datagram_as(name, stream_id, data, peer, None)
            .await
    }

    /// Like [`handle_datagram`](Self::handle_datagram), but binds `user` as the
    /// ambient identity for the call.
    ///
    /// # Errors
    ///
    /// Returns an error when no plugin is loaded, the requested name does not
    /// match the loaded plugin, or the guest rejects the datagram.
    pub async fn handle_datagram_as(
        &self,
        name: &str,
        stream_id: &str,
        data: &[u8],
        peer: &str,
        user: Option<User>,
    ) -> Result<Vec<u8>> {
        let Some(plugin) = self.get(name) else {
            anyhow::bail!("plugin `{name}` is not loaded");
        };
        let res = plugin.handle_datagram_as(stream_id, data, peer, user).await;
        self.guard_trap(res, name)
            .await
            .map_err(anyhow::Error::from)
    }

    /// Deliver one stream lifecycle event (`opened`, `closed`, `error`) to the
    /// loaded plugin's `handle-stream-event` export.
    ///
    /// # Errors
    ///
    /// Returns an error when no plugin is loaded, the requested name does not
    /// match the loaded plugin, or the guest rejects the event.
    pub async fn handle_stream_event(
        &self,
        name: &str,
        stream_id: &str,
        event: StreamEvent,
    ) -> Result<()> {
        self.handle_stream_event_as(name, stream_id, event, None)
            .await
    }

    /// Like [`handle_stream_event`](Self::handle_stream_event), but binds
    /// `user` as the ambient identity for the call.
    ///
    /// # Errors
    ///
    /// Returns an error when no plugin is loaded, the requested name does not
    /// match the loaded plugin, or the guest rejects the event.
    pub async fn handle_stream_event_as(
        &self,
        name: &str,
        stream_id: &str,
        event: StreamEvent,
        user: Option<User>,
    ) -> Result<()> {
        let Some(plugin) = self.get(name) else {
            anyhow::bail!("plugin `{name}` is not loaded");
        };
        let res = plugin.on_stream_event_as(stream_id, event, user).await;
        self.guard_trap(res, name)
            .await
            .map_err(anyhow::Error::from)
    }

    /// Resolve the principal a claimed job runs as.
    ///
    /// `user_id` is `Job.created_by`, which the host stamped at enqueue time:
    /// the authenticated caller for a request-originated job, or `app:<name>`
    /// for a cron/anonymous job. The guest never chooses this value; there is no
    /// `handle-job` parameter for it. A real user is read from the site's
    /// `User` table (with its roles); an `app:<name>` id resolves to the
    /// registered service principal (with its approved roles).
    ///
    /// # Errors
    ///
    /// [`crate::WasmError::UnknownPrincipal`] when `user_id` names neither a
    /// stored `User` nor a registered service principal. A job must not run
    /// silently as an anonymous synthetic identity: the worker retries and then
    /// dead-letters it, and the operator sees which principal is missing.
    pub async fn resolve_job_user(&self, user_id: &str) -> FResult<User> {
        if let Some(app) = user_id.strip_prefix(crate::service_identity::SERVICE_USER_PREFIX) {
            return self
                .service_user(app)
                .ok_or_else(|| crate::WasmError::UnknownPrincipal {
                    user_id: user_id.to_string(),
                });
        }
        match UserStore::new(self.pool.clone()).find_by_id(user_id).await {
            Ok(Some(stored)) => Ok(stored.to_user()),
            Ok(None) => Err(crate::WasmError::UnknownPrincipal {
                user_id: user_id.to_string(),
            }),
            Err(error) => {
                warn!(user_id, %error, "job principal could not be read");
                Err(crate::WasmError::UnknownPrincipal {
                    user_id: user_id.to_string(),
                })
            }
        }
    }

    /// Route one claimed background job into the `handle-job` export of the app
    /// that owns its `job_type`, carrying the type and the JSON `payload` the
    /// enqueue wrote.
    ///
    /// The owner is resolved from the job type, never from
    /// [`PluginStore::loaded`]: with N apps the last-loaded one used to run
    /// every app's jobs, so a schedule of app A executed B's code (or failed
    /// there) and any app could claim any type it liked through
    /// `jobs.enqueue` (WASM-007/SEC-11). See
    /// [`PluginStore::owner_of_job`] for the naming rule.
    ///
    /// There is **no fallback**: with no app loaded, or no app owning the type,
    /// the job fails loudly (the worker retries, then dead-letters) instead of
    /// being silently dropped or handed to an arbitrary app. The server's app
    /// worker registers this behind its job dispatcher so a `job_name` a
    /// schedule enqueues actually reaches the guest — before this, a cron could
    /// be registered but nothing ever ran the app's code for it.
    ///
    /// # Errors
    ///
    /// Returns a typed `not-found` plugin error when no app owns `job_type`, and
    /// the guest's own rejection when the owning app fails the job.
    pub async fn handle_job(&self, job_type: &str, payload: &str) -> Result<String> {
        self.handle_job_as(job_type, payload, None).await
    }

    /// Like [`handle_job`](Self::handle_job), but binds `user` as the ambient
    /// identity for the call (`None` is anonymous).
    ///
    /// # Errors
    ///
    /// Returns a typed `not-found` plugin error when no app owns `job_type`, and
    /// the guest's own rejection when the owning app fails the job.
    pub async fn handle_job_as(
        &self,
        job_type: &str,
        payload: &str,
        user: Option<User>,
    ) -> Result<String> {
        self.handle_job_bounded(job_type, payload, user, None, None)
            .await
    }

    /// [`handle_job_as`](Self::handle_job_as) carrying the job row's own
    /// `timeout` and `job_id`.
    ///
    /// The guest's epoch deadline is `min(timeout, job_call_budget_ms)`: the
    /// operator ceiling always wins, and a job enqueued with a shorter timeout
    /// is interrupted sooner. `None` means the operator's ceiling. `job_id` is
    /// the claimed row's id: it reaches the guest as
    /// `platform.context.job-id` and appears on the job's log line, while
    /// `request-id` stays `none` (a job is not an HTTP request).
    ///
    /// # Errors
    ///
    /// Returns a typed `not-found` plugin error when no app owns `job_type`, the
    /// guest's own rejection when the owning app fails the job, and
    /// [`crate::WasmError::Timeout`] (HTTP 504) when the budget expires.
    pub async fn handle_job_bounded(
        &self,
        job_type: &str,
        payload: &str,
        user: Option<User>,
        timeout: Option<std::time::Duration>,
        job_id: Option<&str>,
    ) -> Result<String> {
        // Keep the empty-store message the worker (and its retry/dead-letter
        // policy) has always seen: nothing is loaded, nothing can own the job.
        if self.plugins().is_empty() {
            warn!(
                job_id = job_id.unwrap_or("-"),
                job_type, "job refused: no app is loaded"
            );
            anyhow::bail!("no plugin loaded");
        }
        let Some(owner) = self.owner_of_job(job_type) else {
            if self.notice_once(format!("job:{job_type}")) {
                warn!(
                    job_id = job_id.unwrap_or("-"),
                    job_type,
                    "no loaded app owns this job type; refused (name app jobs `<app>.<job>`)"
                );
            }
            return Err(job_not_found(
                "-",
                format!("no loaded app owns job type `{job_type}`; name app jobs `<app>.<job>`"),
            ));
        };
        let Some(plugin) = self.get(&owner) else {
            warn!(
                job_id = job_id.unwrap_or("-"),
                app = %owner,
                job_type,
                "the app that owns this job type is not registered"
            );
            return Err(job_not_found(
                &owner,
                format!("app `{owner}` owns job type `{job_type}` but is not registered"),
            ));
        };
        let started = Instant::now();
        let res = plugin
            .on_job(job_type, payload, user, timeout, job_id)
            .await;
        let duration_ms = u64::try_from(started.elapsed().as_millis()).unwrap_or(u64::MAX);
        let job_id = job_id.unwrap_or("-");
        match &res {
            Ok(_) => info!(
                job_id,
                app = %owner,
                job_type,
                duration_ms,
                result = "ok",
                "job finished"
            ),
            Err(error) => warn!(
                job_id,
                app = %owner,
                job_type,
                duration_ms,
                result = job_result(error),
                error = %error,
                "job failed"
            ),
        }
        self.guard_trap(res, &owner)
            .await
            .map_err(anyhow::Error::from)
    }

    /// Serve one UI asset (script, stylesheet, image, …) of the loaded
    /// plugin's `ui-asset` export to the Desk, for `/plugins/{name}/asset/{path}`.
    ///
    /// # Errors
    ///
    /// Returns an error when no plugin is loaded, the requested name does not
    /// match the loaded plugin, or the guest rejects the path.
    pub async fn ui_asset(&self, name: &str, path: &str) -> Result<Vec<u8>> {
        let Some(plugin) = self.get(name) else {
            anyhow::bail!("plugin `{name}` is not loaded");
        };
        let res = plugin.ui_asset(path).await;
        self.guard_trap(res, name)
            .await
            .map_err(anyhow::Error::from)
    }

    /// SSR markup for one of the loaded plugin's widget definitions, for
    /// `GET /plugins/{name}/widget/{widget}?params=…`. `params` is the
    /// instance's (name, value) pairs — the same values the mounted element
    /// receives in the DOM — so server HTML and client hydration agree.
    ///
    /// # Errors
    ///
    /// Returns an error when no plugin is loaded, the requested name does not
    /// match the loaded plugin, or the guest rejects the widget reference.
    pub async fn ui_widget(
        &self,
        name: &str,
        widget: &str,
        params: &[(String, String)],
    ) -> Result<String> {
        self.ui_widget_as(name, widget, params, None).await
    }

    /// Like [`ui_widget`](Self::ui_widget), but binds `user` as the ambient
    /// identity for the call, so SSR that reads documents is authorized as the
    /// real caller. `None` is anonymous.
    ///
    /// # Errors
    ///
    /// Returns an error when no plugin is loaded, the requested name does not
    /// match the loaded plugin, or the guest rejects the widget reference.
    pub async fn ui_widget_as(
        &self,
        name: &str,
        widget: &str,
        params: &[(String, String)],
        user: Option<User>,
    ) -> Result<String> {
        let Some(plugin) = self.get(name) else {
            anyhow::bail!("plugin `{name}` is not loaded");
        };
        let res = plugin.ui_widget_as(widget, params, user).await;
        self.guard_trap(res, name)
            .await
            .map_err(anyhow::Error::from)
    }
}

/// How a failed guest call is classified for the job log line.
fn job_result(error: &crate::WasmError) -> &'static str {
    match error {
        crate::WasmError::Timeout { .. } => "timeout",
        crate::WasmError::Trap { .. } => "trap",
        _ => "error",
    }
}

/// Typed refusal for a job that belongs to no loaded app.
///
/// `NotFound` (404) classifies it as "there is no handler for this type", which
/// the worker can tell apart from a guest failure without parsing text; the
/// message names the naming rule so the fix is mechanical.
fn job_not_found(owner: &str, message: String) -> anyhow::Error {
    anyhow::Error::from(crate::WasmError::PluginError {
        name: owner.to_string(),
        call: "handle-job",
        kind: crate::PluginErrorKind::NotFound,
        message,
    })
}

#[cfg(test)]
mod tests {
    use std::path::PathBuf;
    use std::sync::Arc;

    use super::PluginStore;
    use crate::runtime::{RuntimeConfig, SharedRuntime};

    async fn store() -> PluginStore {
        let runtime = Arc::new(
            SharedRuntime::new(RuntimeConfig {
                enable_epoch_interrupts: false,
                ..Default::default()
            })
            .expect("SharedRuntime"),
        );
        PluginStore::new(runtime, ferris_db::memory_db().await.expect("memory db"))
    }

    fn fixture(dir: &str, file: &str) -> Option<PathBuf> {
        let path = crate::test_support::resolve(&format!(
            "tests/fixtures/{dir}/target/wasm32-wasip2/debug/{file}.wasm"
        ));
        if path.exists() {
            Some(path)
        } else {
            eprintln!(
                "SKIPPED: cargo build --target wasm32-wasip2 \
                 --manifest-path ferris-wasm/tests/fixtures/{dir}/Cargo.toml"
            );
            None
        }
    }

    /// An `app:<name>` job principal resolves to the registered service user
    /// (with its approved roles); an id that names no stored user and no bound
    /// service principal is a typed failure, not a silent role-less identity.
    #[tokio::test]
    async fn a_job_principal_resolves_the_app_identity_not_an_arbitrary_user() {
        let root = std::env::temp_dir().join(format!(
            "ferris-job-principal-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .map_or(0, |duration| duration.as_nanos())
        ));
        let world = root.join("crm");
        std::fs::create_dir_all(&world).expect("world");
        std::fs::write(
            world.join("plugin.toml"),
            "name = \"crm\"\nservice_roles = [\"Sales\"]\n",
        )
        .expect("manifest");
        crate::trust::GrantSet::new(
            Vec::new(),
            Vec::new(),
            Vec::new(),
            vec!["Sales".to_string()],
        )
        .save(&world.join("grants.toml"))
        .expect("grants");

        let store = store().await.with_worlds(&root);
        store.bind_service_user("crm").expect("service identity");
        let user = store.resolve_job_user("app:crm").await.expect("bound app");
        assert_eq!(user.id, "app:crm");
        assert_eq!(user.roles, vec!["Sales".to_string()]);

        let unknown = store
            .resolve_job_user("app:ghost")
            .await
            .expect_err("an unbound service app is refused");
        assert!(
            matches!(
                unknown,
                crate::WasmError::UnknownPrincipal { ref user_id } if user_id == "app:ghost"
            ),
            "unexpected error: {unknown}"
        );

        let missing = store
            .resolve_job_user("nobody@example.com")
            .await
            .expect_err("a missing user is refused");
        assert!(
            matches!(
                missing,
                crate::WasmError::UnknownPrincipal { ref user_id }
                    if user_id == "nobody@example.com"
            ),
            "unexpected error: {missing}"
        );
        let _ = std::fs::remove_dir_all(&root);
    }

    /// WIT `handle-job` on `probe-ok` echoes `"{job-type}|{payload}"`; the trap
    /// probe answers an empty string, so the result tells the two apps apart.
    ///
    /// WASM-007/SEC-11: a job runs in the app that owns its type, not in the
    /// app that happened to be loaded last.
    #[tokio::test]
    async fn a_job_runs_only_in_the_app_that_owns_its_type() {
        let (Some(ok), Some(trap)) = (
            fixture("probe-ok", "probe_ok"),
            fixture("probe-trap", "probe_trap"),
        ) else {
            return;
        };
        let store = store().await;
        store.swap_load_with_name(&ok, "a").await.expect("load a");
        store.swap_load_with_name(&trap, "b").await.expect("load b");
        assert_eq!(store.name().as_deref(), Some("b"), "b is the loaded app");

        let out = store
            .handle_job("a.nightly", "{\"doctype\":\"Task\"}")
            .await
            .expect("the owner runs the job");
        assert_eq!(
            out, "a.nightly|{\"doctype\":\"Task\"}",
            "the job was not routed to app `a`"
        );
    }

    /// A type no loaded app owns is refused with a typed `not-found`, never
    /// handed to an arbitrary app.
    #[tokio::test]
    async fn a_job_type_no_app_owns_is_refused() {
        let (Some(ok), Some(trap)) = (
            fixture("probe-ok", "probe_ok"),
            fixture("probe-trap", "probe_trap"),
        ) else {
            return;
        };
        let store = store().await;
        store.swap_load_with_name(&ok, "a").await.expect("load a");
        store.swap_load_with_name(&trap, "b").await.expect("load b");

        for job_type in ["c.nightly", "task_nightly"] {
            let err = store
                .handle_job(job_type, "{}")
                .await
                .expect_err("two apps make an unprefixed/foreign type ambiguous");
            assert!(
                matches!(
                    err.downcast_ref::<crate::WasmError>(),
                    Some(crate::WasmError::PluginError {
                        kind: crate::PluginErrorKind::NotFound,
                        ..
                    })
                ),
                "expected a typed not-found, got {err:?}"
            );
        }
    }

    /// One app is unambiguous: every job type it enqueues is its own, which is
    /// the behaviour a single-app install (and the scaffold) relies on.
    #[tokio::test]
    async fn a_single_app_owns_unprefixed_job_types() {
        let Some(ok) = fixture("probe-ok", "probe_ok") else {
            return;
        };
        let store = store().await;
        store
            .swap_load_with_name(&ok, "probe")
            .await
            .expect("load probe");
        assert_eq!(store.owner_of_job("task_nightly").as_deref(), Some("probe"));
        let out = store
            .handle_job("task_nightly", "{}")
            .await
            .expect("the only app runs it");
        assert_eq!(out, "task_nightly|{}");
    }

    /// An empty store keeps its loud message for the worker's retry policy.
    #[tokio::test]
    async fn an_empty_store_still_refuses_jobs_loudly() {
        let store = store().await;
        let err = store
            .handle_job("a.nightly", "{}")
            .await
            .expect_err("no app can own the job");
        assert!(format!("{err}").contains("no plugin loaded"), "{err}");
    }
}
