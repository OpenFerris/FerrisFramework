//! Metadata vocabulary, re-exported from the two pure crates that already own it.
//!
//! Nothing is defined here on purpose. `ferris-schema::contract` owns the wire
//! shapes (`DynMeta`, `DynField`, `NamingType`) and `ferris-web-shared::meta`
//! owns the derivations (columns, labels, filters, view modes). Defining a copy
//! in the Desk core would be a third source of truth.
//!
//! The Desk addresses them as `desk_core::meta::…`.

pub use ferris_schema::contract::list::{
    ApiResponse as ListResponse, FILTER_OPERATORS, Filter, FilterOp, ListRequest,
};
pub use ferris_schema::contract::meta::{
    CollectionView, DynCustomPermission, DynDocAction, DynDocLink, DynField, DynIndex, DynMeta,
    DynPermissionRule, NamingType,
};
pub use ferris_web_shared::meta::{
    apply_filters, can_create, display_value, doc_label, docstatus_rank, filter_fields,
    form_fields, is_opaque_name, is_submittable, label_of, link_display, list_columns,
    matches_filter, record_name, standard_filter_fields, title_field, view_modes,
};
