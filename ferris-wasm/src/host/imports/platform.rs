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

use super::classify;

impl crate::ferris::framework::platform::Host for HostState {
    async fn current_user(&mut self) -> Result<wit_platform::User, WitError> {
        classify(self.api().session_current().await).map(UserContext::into_wit)
    }

    async fn can(
        &mut self,
        checks: Vec<wit_platform::PermissionCheck>,
    ) -> Result<Vec<bool>, WitError> {
        let checks: Vec<(String, String, Option<String>)> = checks
            .into_iter()
            .map(|check| (check.doctype, check.action, check.name))
            .collect();
        classify(self.api().session_can_many(&checks).await)
    }

    // The WIT import trait is async; this one answers from local state and has
    // nothing to await.
    #[allow(clippy::unused_async_trait_impl)]
    async fn grants(&mut self) -> Result<GrantSet, WitError> {
        // The effective grant, after intersecting the declaration with the
        // effective set: the app branches on this instead of probing for
        // failures.
        Ok(self.grant_set().to_wit())
    }

    // Feature detection is a local set lookup: async to match the trait, no
    // service call to await.
    #[allow(clippy::unused_async_trait_impl)]
    async fn features(&mut self) -> Result<Vec<String>, WitError> {
        // Feature detection, not a grant: what the **running** host compiled.
        // Ungated on purpose — an app that cannot ask which surfaces exist
        // cannot decide whether to call them, and the answer reveals no tenant
        // data. The set is installed once at boot in
        // `ferris_core::host_features`; a process that never installed one
        // reports an empty list, so a guest hides the optional surfaces instead
        // of calling a service that would answer `unsupported`.
        let mut names: std::collections::BTreeSet<String> = crate::host::host_features()
            .iter()
            .map(str::to_string)
            .collect();
        // `threads` is the one engine surface this crate owns: the server's
        // compile-time set cannot know whether this process's engine enabled
        // the proposal, so the runtime adds it here (and only when it did).
        if self.threads_supported() {
            names.insert("threads".to_string());
        }
        Ok(names.into_iter().collect())
    }

    async fn context(&mut self) -> Result<wit_platform::ExecutionContext, WitError> {
        // Informational, not a grant: the app already knows its own site and
        // the caller's locale. Reading it cannot reveal another tenant.
        classify(self.api().execution_context().await).map(|context| {
            wit_platform::ExecutionContext {
                site: context.site,
                locale: context.locale,
                timezone: context.timezone,
                request_id: context.request_id,
            }
        })
    }

    async fn log(&mut self, level: String, message: String) -> Result<(), WitError> {
        // Primordial: a guest needs no capability to report what it is doing,
        // and the host owns the destination. Validation (levels, empty message,
        // byte cap) lives in `host::log`, shared with the null host.
        let app = self.plugin_name.clone();
        classify(self.api().log(&app, &level, &message).await)
    }
}

impl UserContext {
    fn into_wit(self) -> wit_platform::User {
        self.into()
    }
}
