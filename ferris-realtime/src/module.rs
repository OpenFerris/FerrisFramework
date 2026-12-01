//! The realtime feature as a native module descriptor.
//!
//! Realtime is a socket.io middleware layer mounted on the shared listener, not
//! an `/api` route table: its HTTP surface (`/socket.io`, `/events`) is applied
//! by the host around the router. The module therefore declares the feature in
//! the registry (so presence and ordering are one list) and leaves `routes()`
//! empty; the layer itself stays where it can see the listener.

use ferris_api::Module;

/// The realtime feature.
#[derive(Debug, Default, Clone, Copy)]
pub struct RealtimeModule;

impl Module for RealtimeModule {
    fn name(&self) -> &'static str {
        "realtime"
    }
}
