//! `platform` import bridge: who is calling and which verticals this host
//! binary was actually compiled with.
//!
//! The two identity questions — `current-user` and `can` — are deliberately
//! **ungated**: the WIT contract says reading the caller's own identity needs
//! no capability, and a permission *question* always gets an honest answer
//! (the engine decides what the user sees, the capability decides whether the
//! app may call a service at all).

use crate::ferris::framework::platform as wit_platform;
use crate::ferris::framework::types::Error as WitError;
use crate::ferris::framework::types::GrantSet;
use crate::host::{HostState, UserContext};

use super::{classify, with_state};

impl crate::ferris::framework::platform::Host for HostState {}

impl<T> crate::ferris::framework::platform::HostWithStore<T>
    for wasmtime::component::HasSelf<HostState>
where
    T: 'static,
{
    async fn current_user(
        accessor: &wasmtime::component::Accessor<T, Self>,
    ) -> Result<wit_platform::User, WitError> {
        let call = with_state(accessor, |state| state.call());
        classify(call.api().session_current().await).map(UserContext::into_wit)
    }

    async fn can(
        accessor: &wasmtime::component::Accessor<T, Self>,
        checks: Vec<wit_platform::PermissionCheck>,
    ) -> Result<Vec<bool>, WitError> {
        let call = with_state(accessor, |state| state.call());
        let checks: Vec<(String, String, Option<String>)> = checks
            .into_iter()
            .map(|check| (check.doctype, check.action, check.name))
            .collect();
        classify(call.api().session_can_many(&checks).await)
    }

    // The grant is read from local state: the WIT signature is async, there is
    // no service call to await.
    #[allow(clippy::unused_async_trait_impl)]
    async fn grants(
        accessor: &wasmtime::component::Accessor<T, Self>,
    ) -> Result<GrantSet, WitError> {
        // The effective grant: the manifest request intersected with the
        // operator approval for every specific capability. The app branches on
        // this instead of probing for failures; a declared-but-unapproved
        // capability must not appear here.
        with_state(accessor, |state| Ok(state.effective_grants().to_wit()))
    }

    // Feature detection is a local set lookup: the WIT signature is async,
    // there is no service call to await.
    #[allow(clippy::unused_async_trait_impl)]
    async fn features(
        accessor: &wasmtime::component::Accessor<T, Self>,
    ) -> Result<Vec<String>, WitError> {
        // Feature detection, not a grant: what the **running** host compiled.
        // Ungated on purpose — an app that cannot ask which surfaces exist
        // cannot decide whether to call them, and the answer reveals no tenant
        // data. The set is installed once at boot in
        // `ferris_core::host_features`; a process that never installed one
        // reports an empty list, so a guest hides the optional surfaces instead
        // of calling a service that would answer `unsupported`.
        with_state(accessor, |state| {
            let mut names: std::collections::BTreeSet<String> = crate::host::host_features()
                .iter()
                .map(str::to_string)
                .collect();
            // `threads` is the one engine surface this crate owns: the server's
            // compile-time set cannot know whether this process's engine enabled
            // the proposal, so the runtime adds it here (and only when it did).
            if state.threads_supported() {
                names.insert("threads".to_string());
            }
            // The socket and process surfaces are services the composition root
            // registers at boot, not compile-time features this crate can read:
            // a process that never registered them answers `unsupported`, so it
            // must not advertise the surface either.
            if crate::host::stream_service().is_some() {
                names.insert("udp".to_string());
                names.insert("raw-sockets".to_string());
                names.insert("dns-server".to_string());
            }
            if crate::host::process_service().is_some() {
                names.insert("process".to_string());
            }
            Ok(names.into_iter().collect())
        })
    }

    async fn context(
        accessor: &wasmtime::component::Accessor<T, Self>,
    ) -> Result<wit_platform::ExecutionContext, WitError> {
        // Informational, not a grant: the app already knows its own site and
        // the caller's locale. Reading it cannot reveal another tenant.
        let call = with_state(accessor, |state| state.call());
        classify(call.api().execution_context().await).map(|context| {
            wit_platform::ExecutionContext {
                site: context.site,
                locale: context.locale,
                timezone: context.timezone,
                request_id: context.request_id,
                job_id: context.job_id,
            }
        })
    }

    async fn log(
        accessor: &wasmtime::component::Accessor<T, Self>,
        level: String,
        message: String,
    ) -> Result<(), WitError> {
        // Primordial: a guest needs no capability to report what it is doing,
        // and the host owns the destination. Validation (levels, empty message,
        // byte cap) lives in `host::log`, shared with the null host.
        let call = with_state(accessor, |state| state.call());
        classify(call.api().log(call.plugin(), &level, &message).await)
    }
}

impl UserContext {
    fn into_wit(self) -> wit_platform::User {
        self.into()
    }
}
