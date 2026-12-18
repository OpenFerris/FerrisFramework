//! `GET /backups/<backup>/<artifact>`: administrator download of a CLI backup.
//!
//! `ferris backup` writes a directory per run (`backups/<YYYYMMDDTHHMMSSZ>/`)
//! with `manifest.json`, `database.sqlite`, `files/` and `config/`. This route
//! exposes only the two restorable artifacts, only to `System Manager` and
//! `Administrator`, and never joins a client-supplied path to the filesystem
//! without validating every component.
//!
//! The backup directory is `FERRIS_BACKUPS_DIR`, or `./backups` — the same
//! default `ferris backup` uses. Nothing is written here; the CLI remains the
//! producer.

use std::path::{Component, Path, PathBuf};
use std::sync::Arc;

use axum::extract::Path as AxumPath;
use axum::http::{StatusCode, header};
use axum::response::{IntoResponse, Response};
use axum::routing::get;
use axum::{Extension, Router};
use ferris_api::{Module, ModuleState, OpenApiFragment};
use ferris_auth::middleware::OptionalUser;
use ferris_core::User;
use serde_json::json;
use tokio::fs;

/// Environment variable that relocates the backup root.
pub const BACKUPS_DIR_ENV: &str = "FERRIS_BACKUPS_DIR";

/// Default relative to the project directory, matching `ferris backup`.
pub const DEFAULT_BACKUPS_DIR: &str = "backups";

/// Longest accepted request name; a backup identifier plus an artifact is far
/// shorter than this.
const MAX_NAME: usize = 512;

/// Artifacts a caller may download. `config/ferris.toml` is deliberately not
/// here: it can carry credentials.
const ALLOWED_ARTIFACTS: &[&str] = &["manifest.json", "database.sqlite"];

/// The `/backups` native module.
#[derive(Clone)]
pub struct BackupsModule {
    root: Arc<PathBuf>,
}

impl BackupsModule {
    /// The module over the directory `ferris backup` writes by default.
    #[must_use]
    pub fn from_env() -> Self {
        let root = std::env::var_os(BACKUPS_DIR_ENV)
            .map_or_else(|| PathBuf::from(DEFAULT_BACKUPS_DIR), PathBuf::from);
        Self {
            root: Arc::new(root),
        }
    }

    fn router(&self) -> Router<ModuleState> {
        Router::new()
            .route("/{*name}", get(download))
            .layer(Extension(Arc::clone(&self.root)))
    }
}

impl Module for BackupsModule {
    fn name(&self) -> &'static str {
        "backups"
    }

    fn public_mount(&self) -> &'static str {
        "/backups"
    }

    fn public_routes(&self) -> Router<ModuleState> {
        self.router()
    }

    fn openapi(&self) -> OpenApiFragment {
        OpenApiFragment {
            paths: vec![(
                "/backups/{name}".to_string(),
                json!({
                    "get": {
                        "summary": "Download a backup artifact",
                        "description": "Administrators only. `name` is `<YYYYMMDDTHHMMSSZ>/manifest.json` or `.../database.sqlite`; traversal and any other file are rejected.",
                        "tags": ["backups"],
                        "parameters": [{"name":"name","in":"path","required":true,"schema":{"type":"string"}}],
                        "responses": {
                            "200": { "description": "Backup bytes" },
                            "401": { "description": "No session" },
                            "403": { "description": "Not System Manager/Administrator" },
                            "404": { "description": "Unknown backup, artifact outside the allowlist or unsafe path" }
                        }
                    }
                }),
            )],
        }
    }
}

/// `GET /backups/<backup>/<artifact>`.
async fn download(
    Extension(root): Extension<Arc<PathBuf>>,
    user: OptionalUser,
    AxumPath(name): AxumPath<String>,
) -> Response {
    download_for(user.0.as_ref(), root.as_path(), &name).await
}

/// The handler body, split out so authorization and path policy are testable
/// without an `AuthState`.
async fn download_for(user: Option<&User>, root: &Path, name: &str) -> Response {
    let Some(user) = user else {
        return (StatusCode::UNAUTHORIZED, "authentication required").into_response();
    };
    if !is_backup_admin(user) {
        return (StatusCode::FORBIDDEN, "system administrator only").into_response();
    }
    let Some((backup, artifact)) = parse_backup_name(name) else {
        return not_found();
    };
    let candidate = root.join(&backup).join(&artifact);
    // Resolve symlinks before opening: a link inside the backup tree must not
    // turn this route into an arbitrary file read.
    let Ok(resolved) = fs::canonicalize(&candidate).await else {
        return not_found();
    };
    let Ok(root) = fs::canonicalize(root).await else {
        return not_found();
    };
    if !resolved.starts_with(&root) {
        return not_found();
    }
    if let Ok(metadata) = fs::symlink_metadata(&candidate).await
        && metadata.file_type().is_symlink()
    {
        return not_found();
    }
    let Ok(bytes) = fs::read(&resolved).await else {
        return not_found();
    };
    ferris_core::audit::record(ferris_core::audit::AuditEvent::FileAccess {
        user: user.id.clone(),
        file_type: "backup_download".to_string(),
        reference: format!("{backup}/{artifact}"),
    });
    backup_response(&backup, &artifact, bytes)
}

/// Administrators are the two roles the file store already treats as bypass.
fn is_backup_admin(user: &User) -> bool {
    user.has_any_role(&["Administrator", "System Manager"])
}

/// Split `<backup>/<artifact>` and enforce both allowlists.
fn parse_backup_name(raw: &str) -> Option<(String, String)> {
    let raw = raw.trim_start_matches('/');
    if raw.is_empty() || raw.len() > MAX_NAME || raw.contains(['\0', '\\']) {
        return None;
    }
    let mut components = Path::new(raw).components();
    let Component::Normal(backup) = components.next()? else {
        return None;
    };
    let Component::Normal(artifact) = components.next()? else {
        return None;
    };
    if components.next().is_some() {
        return None;
    }
    let backup = backup.to_str()?;
    let artifact = artifact.to_str()?;
    if !is_backup_dir_name(backup) || !ALLOWED_ARTIFACTS.contains(&artifact) {
        return None;
    }
    Some((backup.to_owned(), artifact.to_owned()))
}

/// `YYYYMMDDTHHMMSSZ`, optionally with the `-N` suffix `ferris backup` adds
/// when two runs land in the same second.
fn is_backup_dir_name(name: &str) -> bool {
    let (base, suffix) = match name.split_once('-') {
        Some((base, suffix)) => (base, Some(suffix)),
        None => (name, None),
    };
    if let Some(suffix) = suffix
        && (suffix.is_empty() || !suffix.bytes().all(|byte| byte.is_ascii_digit()))
    {
        return false;
    }
    let bytes = base.as_bytes();
    bytes.len() == 16
        && bytes[8] == b'T'
        && bytes[15] == b'Z'
        && bytes[..8].iter().all(u8::is_ascii_digit)
        && bytes[9..15].iter().all(u8::is_ascii_digit)
}

/// A backup artifact is a private download: `no-store`, `nosniff` and an
/// attachment disposition so the browser never renders the SQLite file.
fn backup_response(backup: &str, artifact: &str, bytes: Vec<u8>) -> Response {
    let content_type = if artifact == "manifest.json" {
        "application/json"
    } else {
        "application/vnd.sqlite3"
    };
    let filename = format!("{backup}-{artifact}");
    (
        StatusCode::OK,
        [
            (header::CONTENT_TYPE, content_type.to_string()),
            (
                header::CONTENT_DISPOSITION,
                format!("attachment; filename=\"{filename}\""),
            ),
            (header::CACHE_CONTROL, "private, no-store".to_string()),
            (header::X_CONTENT_TYPE_OPTIONS, "nosniff".to_string()),
            (header::CONTENT_LENGTH, bytes.len().to_string()),
        ],
        bytes,
    )
        .into_response()
}

fn not_found() -> Response {
    (StatusCode::NOT_FOUND, "backup not found").into_response()
}

#[cfg(test)]
mod tests {
    use super::*;
    use ferris_core::UserType;
    use std::fs as stdfs;

    fn user_with_roles(email: &str, roles: &[&str]) -> User {
        let mut user = User::new(email.to_string(), email.to_string(), UserType::SystemUser);
        for role in roles {
            user.add_role((*role).to_string());
        }
        user
    }

    fn scratch(label: &str) -> PathBuf {
        let root =
            std::env::temp_dir().join(format!("ferris-backups-{label}-{}", uuid::Uuid::new_v4()));
        stdfs::create_dir_all(&root).unwrap();
        root
    }

    fn backup_fixture(label: &str) -> (PathBuf, String) {
        let root = scratch(label);
        let backup = "20260101T000000Z".to_string();
        stdfs::create_dir_all(root.join(&backup)).unwrap();
        stdfs::write(root.join(&backup).join("manifest.json"), b"{\"format\":1}").unwrap();
        stdfs::write(root.join(&backup).join("database.sqlite"), b"SQLite").unwrap();
        stdfs::write(root.join(&backup).join("secret.txt"), b"no").unwrap();
        (root, backup)
    }

    async fn body(response: Response) -> Vec<u8> {
        axum::body::to_bytes(response.into_body(), usize::MAX)
            .await
            .unwrap()
            .to_vec()
    }

    #[tokio::test]
    async fn anonymous_is_401_and_a_non_admin_is_403() {
        let (root, backup) = backup_fixture("auth");
        let name = format!("{backup}/manifest.json");
        assert_eq!(
            download_for(None, &root, &name).await.status(),
            StatusCode::UNAUTHORIZED
        );
        let plain = user_with_roles("user@example.com", &["User"]);
        assert_eq!(
            download_for(Some(&plain), &root, &name).await.status(),
            StatusCode::FORBIDDEN
        );
        stdfs::remove_dir_all(root).ok();
    }

    #[tokio::test]
    async fn an_admin_downloads_the_manifest_and_the_database() {
        let (root, backup) = backup_fixture("ok");
        let admin = user_with_roles("admin@example.com", &["System Manager"]);
        for artifact in ["manifest.json", "database.sqlite"] {
            let name = format!("{backup}/{artifact}");
            let response = download_for(Some(&admin), &root, &name).await;
            assert_eq!(response.status(), StatusCode::OK, "{name}");
            assert_eq!(
                response.headers().get(header::CACHE_CONTROL).unwrap(),
                "private, no-store"
            );
            assert!(
                response
                    .headers()
                    .get(header::CONTENT_DISPOSITION)
                    .unwrap()
                    .to_str()
                    .unwrap()
                    .starts_with("attachment;"),
                "{name}"
            );
            assert!(!body(response).await.is_empty(), "{name}");
        }
        // `Administrator` is the other accepted role.
        let administrator = user_with_roles("root@example.com", &["Administrator"]);
        assert_eq!(
            download_for(
                Some(&administrator),
                &root,
                &format!("{backup}/manifest.json")
            )
            .await
            .status(),
            StatusCode::OK
        );
        stdfs::remove_dir_all(root).ok();
    }

    #[tokio::test]
    async fn traversal_unknown_names_and_non_whitelisted_files_are_404() {
        let (root, backup) = backup_fixture("reject");
        let admin = user_with_roles("admin@example.com", &["System Manager"]);
        for name in [
            format!("{backup}/../manifest.json"),
            format!("{backup}/../../etc/passwd"),
            "../manifest.json".to_string(),
            "/etc/passwd".to_string(),
            format!("{backup}\\manifest.json"),
            format!("{backup}/secret.txt"),
            format!("{backup}/config/ferris.toml"),
            "20260101T00000Z/manifest.json".to_string(),
        ] {
            assert_eq!(
                download_for(Some(&admin), &root, &name).await.status(),
                StatusCode::NOT_FOUND,
                "{name} must not resolve"
            );
        }
        assert_eq!(
            download_for(Some(&admin), &root, "20260101T000000Z/manifest.json")
                .await
                .status(),
            StatusCode::OK
        );
        assert_eq!(
            download_for(Some(&admin), &root, "20990101T000000Z/manifest.json")
                .await
                .status(),
            StatusCode::NOT_FOUND
        );
        stdfs::remove_dir_all(root).ok();
    }

    #[test]
    fn only_the_timestamp_shape_is_a_backup_name() {
        assert!(is_backup_dir_name("20260101T000000Z"));
        assert!(is_backup_dir_name("20260101T000000Z-3"));
        assert!(!is_backup_dir_name("20260101T00000Z"));
        assert!(!is_backup_dir_name("20260101t000000Z"));
        assert!(!is_backup_dir_name("../20260101T000000Z"));
        assert!(!is_backup_dir_name("20260101T000000Z-x"));
        assert_eq!(
            parse_backup_name("20260101T000000Z/manifest.json"),
            Some(("20260101T000000Z".to_string(), "manifest.json".to_string()))
        );
        assert!(parse_backup_name("20260101T000000Z/files/x.bin").is_none());
    }
}
