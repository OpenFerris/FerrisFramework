//! `/private/files/<path>`: the Frappe-compatible private download.
//!
//! The route resolves the path against `file_refs` (never against the
//! filesystem), requires `is_private`, and applies the same `AccessContext` as
//! `GET /api/files/{id}`. A path that leaves the namespace, an unknown file and
//! a public file are all answered `404`; a file the caller may not read is
//! `403`.

use std::path::Component;
use std::sync::Arc;

use axum::extract::Path as AxumPath;
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use axum::routing::get;
use axum::{Extension, Router};
use ferris_api::{Module, ModuleState, OpenApiFragment};
use ferris_auth::middleware::OptionalUser;
use ferris_core::User;
use serde_json::json;

use super::download_response;
use crate::{AccessContext, FileRef, SignedDownloads};

/// Longest path the route accepts. The store itself never creates names this
/// long; the cap keeps a hostile request from becoming a giant SQL bind.
const MAX_PRIVATE_PATH: usize = 1024;

/// Routes relative to `/private`.
pub(super) fn router(signed: Arc<SignedDownloads>) -> Router<ModuleState> {
    Router::new()
        .route("/files/{*path}", get(private_download))
        .layer(Extension(signed))
}

/// `GET /private/files/<path>` — private bytes for a signed-in caller.
async fn private_download(
    Extension(files): Extension<Arc<SignedDownloads>>,
    user: OptionalUser,
    AxumPath(path): AxumPath<String>,
) -> Response {
    private_download_for(&files, user.0.as_ref(), &path).await
}

/// The handler body, split out so the status policy is testable without an
/// `AuthState`.
async fn private_download_for(
    files: &SignedDownloads,
    user: Option<&User>,
    raw_path: &str,
) -> Response {
    let Some(user) = user else {
        return super::unauthorized();
    };
    let Some(path) = normalize_private_path(raw_path) else {
        return not_found();
    };
    let file = match resolve_private_file(files, &path).await {
        Ok(file) => file,
        Err(response) => return response,
    };
    let context = AccessContext::for_user(user);
    if !file.can_read(&context) {
        return (StatusCode::FORBIDDEN, "you cannot read this file").into_response();
    }
    match files.store().download(&file, &context).await {
        Ok(bytes) => {
            ferris_core::audit::record(ferris_core::audit::AuditEvent::FileAccess {
                user: user.id.clone(),
                file_type: "private_download".to_string(),
                reference: file.id.clone(),
            });
            download_response(&file, bytes)
        }
        Err(error) => super::failure(&error),
    }
}

/// Resolve `path` to a **private** file reference.
///
/// The storage path is tried first (`uploads/<id>.pdf`), then the display
/// filename (`informe.pdf`) because a caller may only know the name it sees in
/// the Desk. The ACL is checked by the caller; here a public row is treated as
/// absent so `/private/files` never becomes a second public download.
// A handler error is a ready response; the crate's `Result` is already this
// large everywhere else, and boxing only this path buys nothing.
#[allow(clippy::result_large_err)]
async fn resolve_private_file(files: &SignedDownloads, path: &str) -> Result<FileRef, Response> {
    let manager = files.manager();
    let file = match manager.get_file_ref_by_path(path).await {
        Ok(Some(file)) => Some(file),
        Ok(None) => {
            let name = path.rsplit('/').next().unwrap_or(path);
            manager
                .get_file_ref_by_name(name)
                .await
                .map_err(|error| super::failure(&error))?
        }
        Err(error) => return Err(super::failure(&error)),
    };
    match file {
        Some(file) if file.is_private => Ok(file),
        _ => Err(not_found()),
    }
}

/// Normalise the wildcard path and reject anything that is not a plain,
/// relative key: absolute paths, `..`, `.`, backslashes and NUL bytes.
///
/// `private/` is accepted as an optional prefix, so both
/// `/private/files/informe.pdf` and `/private/files/private/informe.pdf` name
/// the same file, as Frappe does.
fn normalize_private_path(raw: &str) -> Option<String> {
    let raw = raw.trim_start_matches('/');
    if raw.is_empty() || raw.len() > MAX_PRIVATE_PATH || raw.contains(['\0', '\\']) {
        return None;
    }
    if std::path::Path::new(raw)
        .components()
        .any(|component| !matches!(component, Component::Normal(_)))
    {
        return None;
    }
    let raw = raw.strip_prefix("private/").unwrap_or(raw);
    (!raw.is_empty()).then(|| raw.to_string())
}

fn not_found() -> Response {
    (StatusCode::NOT_FOUND, "file not found").into_response()
}

impl Module for crate::module::PrivateFilesModule {
    fn name(&self) -> &'static str {
        "files-private"
    }

    fn public_mount(&self) -> &'static str {
        "/private"
    }

    fn public_routes(&self) -> Router<ModuleState> {
        self.signed
            .get()
            .and_then(Clone::clone)
            .map_or_else(Router::new, router)
    }

    fn openapi(&self) -> OpenApiFragment {
        if self.signed.get().and_then(Clone::clone).is_none() {
            return OpenApiFragment::default();
        }
        OpenApiFragment {
            paths: vec![(
                "/private/files/{path}".to_string(),
                json!({
                    "get": {
                        "summary": "Download a private file the caller may read",
                        "description": "Requires a session. The path is resolved against the file metadata; traversal is rejected and public files are not served here.",
                        "tags": ["files"],
                        "parameters": [{"name":"path","in":"path","required":true,"schema":{"type":"string"}}],
                        "responses": {
                            "200": { "description": "File bytes" },
                            "401": { "description": "No session" },
                            "403": { "description": "The file belongs to another user" },
                            "404": { "description": "Unknown or public file, or an unsafe path" }
                        }
                    }
                }),
            )],
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::reference::FileReferenceManager;
    use crate::signed_url::FileUrlSigner;
    use crate::store::{FileStore, FileUpload, StorageBackend, StoreConfig, UploadOptions};
    use ferris_core::UserType;
    use std::time::Duration;

    fn user_with_roles(email: &str, roles: &[&str]) -> User {
        let mut user = User::new(email.to_string(), email.to_string(), UserType::SystemUser);
        for role in roles {
            user.add_role((*role).to_string());
        }
        user
    }

    async fn fixture() -> (Arc<SignedDownloads>, User, User, User, String) {
        let db = ferris_db::memory_db().await.unwrap();
        let store = Arc::new(
            FileStore::new(StoreConfig {
                backend: StorageBackend::Memory,
                local_path: None,
                ..Default::default()
            })
            .await
            .unwrap()
            .with_db(db.clone()),
        );
        store.init().await.unwrap();
        let manager = Arc::new(FileReferenceManager::new(db).with_store(Arc::clone(&store)));
        manager.init().await.unwrap();

        let owner = user_with_roles("owner@example.com", &[]);
        let other = user_with_roles("other@example.com", &[]);
        let admin = user_with_roles("admin@example.com", &["System Manager"]);
        let content = b"private bytes".to_vec();
        let uploaded = store
            .upload(
                FileUpload {
                    filename: "informe.pdf".to_string(),
                    content_type: "application/pdf".to_string(),
                    size: content.len() as u64,
                    checksum: String::new(),
                    content,
                },
                UploadOptions {
                    private: true,
                    user_id: owner.id.clone(),
                    ..Default::default()
                },
            )
            .await
            .unwrap();
        // Keep the path from the row the store just wrote: the download route
        // addresses exactly that key.
        let path = manager
            .get_file_ref(&uploaded.id)
            .await
            .unwrap()
            .unwrap()
            .path;
        let signed = Arc::new(SignedDownloads::new(
            store,
            manager,
            FileUrlSigner::new(Vec::new(), Duration::from_secs(60)),
        ));
        (signed, owner, other, admin, path)
    }

    async fn body(response: Response) -> Vec<u8> {
        axum::body::to_bytes(response.into_body(), usize::MAX)
            .await
            .unwrap()
            .to_vec()
    }

    #[tokio::test]
    async fn anonymous_is_401_and_a_non_owner_is_403() {
        let (files, owner, other, _, path) = fixture().await;

        assert_eq!(
            private_download_for(&files, None, &path).await.status(),
            StatusCode::UNAUTHORIZED
        );
        assert_eq!(
            private_download_for(&files, Some(&other), &path)
                .await
                .status(),
            StatusCode::FORBIDDEN
        );

        let response = private_download_for(&files, Some(&owner), &path).await;
        assert_eq!(response.status(), StatusCode::OK);
        assert_eq!(body(response).await, b"private bytes");
    }

    #[tokio::test]
    async fn an_admin_reads_any_private_file() {
        let (files, _, _, admin, path) = fixture().await;
        let response = private_download_for(&files, Some(&admin), &path).await;
        assert_eq!(response.status(), StatusCode::OK);
        assert_eq!(body(response).await, b"private bytes");
    }

    #[tokio::test]
    async fn a_file_resolves_by_its_display_name_too() {
        let (files, owner, _, _, _) = fixture().await;
        let response = private_download_for(&files, Some(&owner), "informe.pdf").await;
        assert_eq!(response.status(), StatusCode::OK);
    }

    #[tokio::test]
    async fn traversal_and_unknown_paths_are_404() {
        let (files, owner, _, _, _) = fixture().await;
        for path in [
            "../secret",
            "/etc/passwd",
            "uploads/../../etc/passwd",
            "uploads\\..\\secret",
            "uploads/./secret",
            "",
        ] {
            assert_eq!(
                private_download_for(&files, Some(&owner), path)
                    .await
                    .status(),
                StatusCode::NOT_FOUND,
                "{path} must not resolve"
            );
        }
        assert_eq!(
            private_download_for(&files, Some(&owner), "missing.pdf")
                .await
                .status(),
            StatusCode::NOT_FOUND
        );
    }

    #[tokio::test]
    async fn a_public_file_is_not_served_by_the_private_route() {
        let (files, owner, _, _, _) = fixture().await;
        let mut options = UploadOptions {
            private: false,
            user_id: owner.id.clone(),
            ..Default::default()
        };
        options.folder = "uploads".to_string();
        let content = b"public".to_vec();
        let public = files
            .store()
            .upload(
                FileUpload {
                    filename: "public.txt".to_string(),
                    content_type: "text/plain".to_string(),
                    size: content.len() as u64,
                    checksum: String::new(),
                    content,
                },
                options,
            )
            .await
            .unwrap();
        let path = files
            .manager()
            .get_file_ref(&public.id)
            .await
            .unwrap()
            .unwrap()
            .path;
        assert_eq!(
            private_download_for(&files, Some(&owner), &path)
                .await
                .status(),
            StatusCode::NOT_FOUND
        );
    }

    #[test]
    fn the_path_normaliser_accepts_frappe_and_storage_keys() {
        assert_eq!(
            normalize_private_path("/uploads/f1.pdf").as_deref(),
            Some("uploads/f1.pdf")
        );
        assert_eq!(
            normalize_private_path("private/informe.pdf").as_deref(),
            Some("informe.pdf")
        );
        assert!(normalize_private_path("../x").is_none());
        assert!(normalize_private_path("a/../../x").is_none());
        assert!(normalize_private_path("/").is_none());
        assert!(normalize_private_path("a\\b").is_none());
    }
}
