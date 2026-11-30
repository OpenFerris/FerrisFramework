//! A loaded app plugin: the instance, the export calls and the selective WASI
//! linker that backs it.

mod call;
mod errors;
mod exports;
mod instance;
mod virtual_doctype;
mod virtual_field;
mod wasi;

pub(crate) use call::in_guest_call;
pub use exports::PLUGIN_ROUTE_ID;
pub use instance::Plugin;
pub use virtual_doctype::VIRTUAL_ROUTE_ID;
pub use virtual_field::VIRTUAL_FIELD_ROUTE_ID;
