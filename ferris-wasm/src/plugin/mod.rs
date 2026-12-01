//! A loaded app plugin: the instance, the export calls and the selective WASI
//! linker that backs it.

mod call;
mod errors;
mod exports;
mod instance;
mod lifecycle;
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
pub use virtual_doctype::VIRTUAL_ROUTE_ID;
pub use virtual_field::VIRTUAL_FIELD_ROUTE_ID;
