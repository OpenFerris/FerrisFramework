//! A loaded app plugin: the instance, the export calls and the selective WASI
//! linker that backs it.

mod call;
mod errors;
mod exports;
mod instance;
mod lifecycle;
mod pool;
mod stream;
pub(crate) mod threads;
mod virtual_doctype;
mod virtual_field;
pub(crate) mod wasi;

pub(crate) use call::{call_stack, in_guest_call, with_call_stack};
pub use exports::PLUGIN_ROUTE_ID;
pub use instance::Plugin;
pub(crate) use instance::prepare_store;
pub use lifecycle::{
    APP_INSTALL_ROUTE_ID, APP_MIGRATE_ROUTE_ID, APP_UNINSTALL_ROUTE_ID, LifecycleHook,
    lifecycle_request,
};
pub use pool::{InstanceLease, PluginPool};
// The raw seam over the generated `stream<u8>` records. Public because the
// preview-3 integration test (`tests/p3_wasi.rs`) drives `call_handle_request`
// directly; every product path goes through `Plugin`/`PluginStore` instead.
pub use stream::{drain_response, lower_request};
pub use virtual_doctype::VIRTUAL_ROUTE_ID;
pub use virtual_field::{VIRTUAL_FIELD_ROUTE_ID, VIRTUAL_FIELDS_ROUTE_ID};
// The preview-3 WASI shape lives beside the preview-2 one so the two linkers can
// be built from the same composition root. Public because the p3 integration
// test (`tests/p3_wasi.rs`) assembles a raw `Linker<RealHostState>` to prove the
// fail-closed behaviour before the store's linker bank grows the p3 shape.
pub use wasi::add_selective_wasi_p3;

/// Run one dispatch, moving a **re-entrant** call to a fresh thread.
///
/// A guest call that re-enters the host from inside an export (a document hook
/// invoking another instance) cannot start another store's event loop on the
/// current fiber stack. It also runs on a stack already busy with the outer
/// document write, so even building the nested future there is fragile. The
/// call keeps its identity (`with_user`/`with_job` scope inside the future) and
/// carries the current instance stack, so the new thread still excludes every
/// store the outer frame holds.
pub async fn dispatch_on_fresh_thread<T, F>(make: F) -> T
where
    F: FnOnce() -> std::pin::Pin<Box<dyn std::future::Future<Output = T> + Send>> + Send,
    T: Send,
{
    if in_guest_call() {
        let stack = call_stack();
        // Construct the nested future *inside* the new thread and heap-allocate
        // it: the state machine is large enough that creating it on the already
        // deep host-import stack is what overflows before the dispatch starts.
        crate::setup::block_on(with_call_stack(stack, async move { make().await }))
    } else {
        make().await
    }
}
