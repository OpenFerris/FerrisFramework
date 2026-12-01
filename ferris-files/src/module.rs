//! The files feature as a native module.
//!
//! The `DocType` is always declarative. With the `http` feature the same module
//! also owns the Desk routes and the public signed download, and its `boot`
//! builds the shared store those handlers use.
//!
//! `PrivateFilesModule` is the second public mount of the same feature: the
//! `Module` contract allows one prefix per module, and `/files` already belongs
//! to signed downloads. This adapter shares the exact `SignedDownloads` handle
//! (same store, same metadata table, same ACL) and only adds the
//! Frappe-compatible `/private/files/<path>` read.

use std::sync::{Arc, OnceLock};

use crate::SignedDownloads;

/// The file service and the routes that expose it.
#[derive(Default, Clone)]
pub struct FilesModule {
    pub(crate) signed: Arc<OnceLock<Option<Arc<SignedDownloads>>>>,
}

impl FilesModule {
    /// A second module over the same service, mounted at `/private`.
    ///
    /// It boots nothing: [`FilesModule::boot`] already opened the store and
    /// filled the shared cell. The composition root registers both, so the
    /// private route is only mounted when the store exists.
    #[must_use]
    pub fn private_mount(&self) -> PrivateFilesModule {
        PrivateFilesModule {
            signed: Arc::clone(&self.signed),
        }
    }
}

/// `/private/files/<path>`: an ACL-checked read of a **private** blob.
#[derive(Default, Clone)]
pub struct PrivateFilesModule {
    pub(crate) signed: Arc<OnceLock<Option<Arc<SignedDownloads>>>>,
}
