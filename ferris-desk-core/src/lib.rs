//! The Ferris Desk state machine.
//!
//! This crate is the **brain** of the Desk and nothing else: it holds no
//! `RwSignal`, no `fetch`, no `localStorage`, no router and no runtime. It
//! answers three questions and stops there:
//!
//! 1. **What does the metadata allow?** [`rules`] evaluates `depends_on`,
//!    `read_only_depends_on` and `mandatory_depends_on`; [`meta`] re-exports the
//!    column, filter and label helpers the Desk and the engine already share.
//! 2. **What does the form hold?** [`form`] owns the field model, the layout
//!    derivation, validation and the payload builder. Validation returns
//!    [`form::FieldError`] values carrying **message keys**, never translated
//!    prose: the adapter owns the catalogue.
//! 3. **What happens next?** [`form::reduce`] and [`list::reduce`] turn a
//!    command into the next state plus the [`effect::Effect`]s the adapter must
//!    execute. The form also reports what changed as [`form::FormEvent`]s
//!    (a field or a child row), which the adapter delivers to Client Scripts
//!    after the view is applied. The core never performs I/O, so it cannot
//!    erase the boundary between "decided" and "stored".
//!
//! Permissions are **not** decided here. The server is the authority; this crate
//! only projects what the metadata and the loaded document already say
//! (`read_only`, `allow_on_submit`, `docstatus`). A client that authorised
//! itself would be a second source of truth and a false sense of security.
//!
//! Everything compiles for `wasm32-unknown-unknown` and for native without a
//! feature flag, which is what lets the same tests run in milliseconds and the
//! same code run in the browser and in Tauri.

#![forbid(unsafe_code)]

mod decimal;
pub mod effect;
pub mod form;
pub mod list;
pub mod meta;
pub mod model;
pub mod rules;
pub mod wire;

pub use effect::{Effect, Intent, Level, MessageKey, WriteVerb};
pub use ferris_schema::contract::workflow::{
    WorkflowSpec, WorkflowStateSpec, WorkflowTransitionSpec,
};
pub use form::{
    FormCommand, FormEvent, FormMode, FormNeighbours, FormReduction, FormState, FormView,
    WorkflowStateView, WorkflowTransitionView, WorkflowView,
};
pub use list::{ListCommand, ListState, ListView};
pub use model::{FieldError, FieldState, FieldValue};
pub use wire::{ApiRequest, ApiResponse};
