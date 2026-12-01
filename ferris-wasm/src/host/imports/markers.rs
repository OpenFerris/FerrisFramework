//! Marker impls for the data-only imported interfaces.
//!
//! `types`, `descriptor` and its three sub-interfaces carry records and
//! variants but no functions the guest can call; the host still has to satisfy
//! each empty `Host` trait so the component links.

impl crate::ferris::framework::types::Host for crate::host::HostState {}

impl crate::ferris::framework::descriptor::Host for crate::host::HostState {}

impl crate::ferris::framework::descriptor_data::Host for crate::host::HostState {}

impl crate::ferris::framework::descriptor_ui::Host for crate::host::HostState {}

impl crate::ferris::framework::descriptor_network::Host for crate::host::HostState {}
