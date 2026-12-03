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

pub(crate) use call::in_guest_call;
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
pub use virtual_field::VIRTUAL_FIELD_ROUTE_ID;
// The preview-3 WASI shape lives beside the preview-2 one so the two linkers can
// be built from the same composition root. Public because the p3 integration
// test (`tests/p3_wasi.rs`) assembles a raw `Linker<RealHostState>` to prove the
// fail-closed behaviour before the store's linker bank grows the p3 shape.
pub use wasi::add_selective_wasi_p3;
