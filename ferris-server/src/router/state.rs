//! Axum application state.
//!
//! The state is assembled from the substates the compiled features provide: the
//! built Desk SPA only with `web`, the pubsub bus and the plugin store only
//! with `wasm`; `api`, `auth` and `session` are always there — they are what an
//! API-only server is made of.

use std::sync::Arc;

#[cfg(feature = "wasm")]
use crate::sse::PubsubBus;
use axum::extract::FromRef;
use ferris_api::{ApiState, OAuthState, SessionHandlers};
use ferris_auth::AuthState;
use ferris_core::I18n;

/// Unified application state containing all substates.
#[derive(Clone)]
pub struct AppState {
    /// The built Solid Desk, when the `web` role found a bundle. Absent
    /// without `web`, or when the deployment did not build the SPA.
    #[cfg(feature = "web")]
    pub(crate) desk: Option<super::desk::DeskAssets>,
    pub api: ApiState,
    /// Enabled `Server Script`/`Client Script` rows. The server-script hooks and
    /// the `/api/method/script.*` handlers read this shared catalogue; a save or
    /// delete of a `Server Script` replaces its snapshot.
    pub scripts: std::sync::Arc<super::scripts::ScriptCatalog>,
    pub auth: AuthState,
    /// Public session endpoints (login/logout/session): shares the auth
    /// middleware's session store and the api pool.
    pub session: SessionHandlers,
    /// The OAuth2 login surface (`/api/oauth/*`). Built here, alongside the
    /// session handlers, because the callback opens a session through the same
    /// `axum-login` backend; empty (no providers) when the operator configured
    /// none.
    pub oauth: OAuthState,
    /// Process-wide pubsub bus backing the `/events` SSE bridge. Present only
    /// with `wasm`: the bus is the plugin `pubsub::publish` fan-out, so a build
    /// with no guest runtime has nothing to publish.
    #[cfg(feature = "wasm")]
    pub pubsub: PubsubBus,
    /// Public origin the Desk is served from (`[server] external_url`), used to
    /// tell the Desk's own API traffic from external API calls when deciding
    /// whether an `API Request Log` row is worth keeping. `None` falls back to
    /// the request's `Host` header; see `observability::is_external_api_request`.
    pub api_log_base_origin: Option<String>,
    /// The loaded app plugins. `None` when this process publishes no apps.
    /// Carried on the state so a declared route (`/plugins/*` aside) can resolve
    /// its app without a second router-wide state type. Absent without `wasm`.
    #[cfg(feature = "wasm")]
    pub plugins: Option<Arc<ferris_wasm::PluginStore>>,
    /// Locale policy and embedded catalogues.
    pub i18n: I18n,
    /// The outbound/inbound email transport, when the `email` feature built it.
    /// `None` in a serve-only process (no worker/scheduler role), where the
    /// email routes answer `503` instead of pretending a queue will drain.
    #[cfg(feature = "email")]
    pub(crate) email: Option<Arc<crate::background::EmailHub>>,
    /// Per-user send window. Shared by every email route so a caller cannot
    /// multiply the budget by choosing a different endpoint.
    #[cfg(feature = "email")]
    pub(crate) email_limiter: Arc<super::email::EmailRateLimiter>,
    /// Per-user window for `/api/console/query`. One instance so the budget is
    /// per account, not per request or per route.
    #[cfg(feature = "report")]
    pub(crate) console_limiter: Arc<super::console::ConsoleRateLimiter>,
}

impl FromRef<AppState> for ApiState {
    fn from_ref(state: &AppState) -> ApiState {
        state.api.clone()
    }
}

impl FromRef<AppState> for AuthState {
    fn from_ref(state: &AppState) -> AuthState {
        state.auth.clone()
    }
}

impl FromRef<AppState> for SessionHandlers {
    fn from_ref(state: &AppState) -> SessionHandlers {
        state.session.clone()
    }
}

/// The OAuth routes resolve their own state out of `AppState`, which is what
/// lets `Router<AppState>` embed them (`oauth_router_with_state`).
impl FromRef<AppState> for OAuthState {
    fn from_ref(state: &AppState) -> OAuthState {
        state.oauth.clone()
    }
}

#[cfg(feature = "wasm")]
impl FromRef<AppState> for PubsubBus {
    fn from_ref(state: &AppState) -> PubsubBus {
        state.pubsub.clone()
    }
}

impl FromRef<AppState> for I18n {
    fn from_ref(state: &AppState) -> I18n {
        state.i18n.clone()
    }
}

// NOTE: this allocates a fresh `Arc` on every extraction. If any handler relies
// on `Arc<ApiState>` being extracted on the hot path, consider changing
// `AppState::api` to `Arc<ApiState>` and returning `state.api.clone()` here.
impl FromRef<AppState> for Arc<ApiState> {
    fn from_ref(state: &AppState) -> Self {
        Arc::new(ApiState::from_ref(state))
    }
}
