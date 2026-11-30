//! The CMS/public-site surface, independent of the Desk UI.
//!
//! Extracted from the retired Leptos Desk (ADR 0002): the `Website` DocTypes, their
//! workspace, the Markdown renderer and the raw page/form renderers.
//! Nothing here depends on Leptos, so `ferris-server` can serve the public site
//! (and register the CMS catalogue) without compiling the Desk.

#![forbid(unsafe_code)]

pub mod doctypes;
pub mod markdown;
pub mod module;
pub mod website;
pub mod workspaces;

pub use module::WebsiteModule;
pub use website::{
    Blog, BlogPost, Comment, Discussion, PUBLIC_SUBMISSION_DOCTYPES, RenderedPage, SiteSettings,
    WebForm, WebPage, WebsiteRouter, normalize_route, render_raw_document,
};
