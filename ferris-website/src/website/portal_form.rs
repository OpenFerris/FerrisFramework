//! The authenticated portal over stored `Web Form` submissions.
//!
//! A public form writes a document owned by the caller (or by `Guest` when the
//! form opted into anonymous capture). This module is the other half: the
//! signed-in owner lists, reads, edits and deletes **their own** submissions,
//! and an administrator previews what a form would publish.
//!
//! Every operation runs through [`ferris_api::DocStore`] under the real user, so
//! the engine's role rules and `User Permission` narrowing apply exactly as
//! they do on `/api/resource/*`. On top of that, each entry point re-checks the
//! `owner` column and the flags the form declares:
//!
//! * `show_list` gates the list;
//! * `allow_edit` gates read, update and delete;
//! * an update only accepts the fields the form publishes, never `owner`,
//!   `name`, `docstatus` or any other engine-owned column.
//!
//! Nothing here is mounted without a session: the host wraps these handlers in
//! `require_auth` and the writes in `require_csrf`.

use std::collections::HashMap;

use ferris_api::DocStore;
use ferris_core::{AuthzError, Error, Result, User, Value};
use ferris_db::Db;
use ferris_document::ListQuery;

use super::settings::SiteSettings;
use super::{WebForm, WebPage, normalize_route};

/// Load a stored `Web Form` and resolve its inputs.
///
/// The form definition is public site configuration (the same row the public
/// resolver reads), so it is read as the service principal; the **submissions**
/// are always read and written as the real caller. A user without `Read` on
/// `Web Form` therefore cannot enumerate other forms, but can manage the
/// documents a published form created.
///
/// # Errors
///
/// A missing form, an unknown target `DocType`, a declared field the target no
/// longer has, and the storage/metadata error of the read.
pub async fn load_form(pool: &Db, name: &str) -> Result<WebForm> {
    let meta = ferris_api::effective_meta(pool, "Web Form").await?;
    let series = meta
        .as_ref()
        .map(|meta| meta.naming_series.clone())
        .unwrap_or_default();
    let mut context = ferris_document::EngineContext::new("Web Form", series).allow_anonymous(true);
    if let Some(meta) = &meta {
        context = context.with_meta(meta);
    }
    let row = ferris_document::DocumentEngine::new(pool.clone())
        .get(&context, name)
        .await?;
    let form = WebForm::from_stored_row(&row).ok_or_else(|| {
        Error::Document(ferris_core::DocumentError::NotFound {
            doctype: "Web Form".to_string(),
            name: name.to_string(),
        })
    })?;
    let target = ferris_api::effective_meta(pool, &form.doctype).await?;
    form.resolve_fields(target.as_ref())
}

/// Upper bound on the rows one portal list returns.
///
/// The Desk pages a submission list client-side; a person rarely has more than
/// a handful, and the cap keeps the query bounded if a form is abused.
pub const MAX_PORTAL_ROWS: u32 = 200;

/// Upper bound on the routes a sitemap/preview scan materialises.
const MAX_ROUTE_ROWS: u32 = 2_000;

/// List the caller's submissions of `form`.
///
/// The filter is pushed to the engine (`owner = caller`) and re-checked in Rust
/// so a future change to the engine's read scope cannot silently widen the
/// portal. `show_list` must be on: a form that does not publish the list does
/// not become a way to enumerate documents.
///
/// # Errors
///
/// A permission error when the portal is disabled or the caller cannot read the
/// target `DocType`, and the engine's storage error.
pub async fn list_submissions(pool: &Db, user: &User, form: &WebForm) -> Result<Vec<Value>> {
    require_flag(form.show_list, "list", form)?;
    let params = ferris_api::ListParams {
        filters: Some(HashMap::from([(
            "owner".to_string(),
            Value::string(user.id.clone()),
        )])),
        limit: Some(MAX_PORTAL_ROWS),
        order_by: Some("modified desc".to_string()),
        ..Default::default()
    };
    let page = ferris_document::with_user(
        Some(user.clone()),
        DocStore::list(pool, &form.doctype, &params),
    )
    .await?;
    Ok(page
        .data
        .into_iter()
        .filter(|document| owns(document, user))
        .collect())
}

/// Read one of the caller's submissions.
///
/// # Errors
///
/// A permission error when `allow_edit` is off or the document belongs to
/// somebody else, the engine's read error, and the storage error.
pub async fn get_submission(pool: &Db, user: &User, form: &WebForm, name: &str) -> Result<Value> {
    require_flag(form.allow_edit, "read", form)?;
    owned_submission(pool, user, form, name).await
}

/// Update one of the caller's submissions with the form's own fields.
///
/// # Errors
///
/// The same permission/storage errors as [`get_submission`], plus the
/// validation error of a field outside the form or an invalid value.
pub async fn update_submission(
    pool: &Db,
    user: &User,
    form: &WebForm,
    name: &str,
    patch: &Value,
) -> Result<Value> {
    require_flag(form.allow_edit, "write", form)?;
    let stored = owned_submission(pool, user, form, name).await?;
    let cleaned = form.validate_partial(patch)?;
    if cleaned.as_object().is_some_and(|map| map.is_empty()) {
        return Ok(stored);
    }
    ferris_document::with_user(
        Some(user.clone()),
        DocStore::update(pool, &form.doctype, name, cleaned),
    )
    .await
}

/// Delete one of the caller's submissions.
///
/// The engine still decides: an owner shortcut grants read/write, **not**
/// delete, so the target `DocType` must grant `Delete` (or the caller hold
/// `System Manager`). That is deliberate — `allow_edit` does not invent a
/// stronger right than the metadata declares.
///
/// # Errors
///
/// The permission/storage errors above plus the engine's delete decision.
pub async fn delete_submission(pool: &Db, user: &User, form: &WebForm, name: &str) -> Result<()> {
    require_flag(form.allow_edit, "delete", form)?;
    let _stored = owned_submission(pool, user, form, name).await?;
    ferris_document::with_user(
        Some(user.clone()),
        DocStore::delete(pool, &form.doctype, name),
    )
    .await
}

/// The install-wide `Website Settings`, read as the service principal.
///
/// The Single is public site configuration, not caller data; the read bypasses
/// the `Read` grant (only `System Manager` has one) without bypassing the write,
/// which stays on the normal API path.
///
/// # Errors
///
/// The storage/metadata error of the read. A missing row is an empty object.
pub async fn site_settings(pool: &Db) -> Result<SiteSettings> {
    let value = DocStore::read_single_system(pool, "Website Settings").await?;
    Ok(SiteSettings::from_value(&value))
}

/// Every route the built-in `Web Page`/`Web Form` catalogues publish.
///
/// Used by `/sitemap.xml` and by the route inventory the Desk consults before
/// saving. Routes are normalised, de-duplicated and sorted so two callers agree
/// on the order.
///
/// # Errors
///
/// The storage/metadata error of either list.
pub async fn published_routes(pool: &Db) -> Result<Vec<String>> {
    let mut routes = Vec::new();
    for row in list_rows(pool, "Web Page").await? {
        if let Some(page) = WebPage::from_value(&row) {
            routes.push(page.route);
        }
    }
    for row in list_rows(pool, "Web Form").await? {
        if let Some(form) = WebForm::from_value(&row) {
            routes.push(form.route);
        }
    }
    routes.sort();
    routes.dedup();
    Ok(routes)
}

/// The route inventory: every stored CMS route, its source and any collision.
///
/// This is the save-time half of the `Web Page`/`Web Form` collision rule: the
/// public resolver applies precedence (`Web Page` > `Web Form` > `Dashboard` >
/// 404), so the Desk must be able to warn an editor before a second row makes
/// the first unreachable. The endpoint is administrator-only (it is mounted
/// with the rest of `/api/website`).
///
/// # Errors
///
/// The storage/metadata error of either list.
pub async fn route_inventory(pool: &Db) -> Result<Value> {
    let mut entries = Vec::new();
    for (doctype, field) in [("Web Page", None), ("Web Form", Some("doc_type"))] {
        for row in list_rows(pool, doctype).await? {
            let Some(route) = row
                .get("route")
                .and_then(Value::as_str)
                .map(normalize_route)
            else {
                continue;
            };
            let mut entry = ferris_core::Map::new();
            entry.insert("route".to_string(), Value::string(route));
            entry.insert("source".to_string(), Value::string(doctype));
            entry.insert(
                "title".to_string(),
                row.get("title")
                    .cloned()
                    .unwrap_or(Value::String(String::new())),
            );
            entry.insert(
                "published".to_string(),
                row.get("published").cloned().unwrap_or(Value::Bool(false)),
            );
            if let Some(field) = field {
                entry.insert(
                    "doctype".to_string(),
                    row.get(field).cloned().unwrap_or(Value::Null),
                );
            }
            entries.push(Value::Object(entry));
        }
    }

    let mut by_route: HashMap<String, Vec<Value>> = HashMap::new();
    for entry in &entries {
        if let Some(route) = entry.get("route").and_then(Value::as_str) {
            by_route
                .entry(route.to_string())
                .or_default()
                .push(entry.clone());
        }
    }

    let mut collisions = Vec::new();
    let mut reserved = Vec::new();
    for (route, rows) in &by_route {
        if rows.len() > 1 {
            let mut sources: Vec<Value> = rows
                .iter()
                .filter_map(|row| row.get("source").cloned())
                .collect();
            sources.sort_by(|left, right| left.as_str().cmp(&right.as_str()));
            let mut collision = ferris_core::Map::new();
            collision.insert("route".to_string(), Value::string(route.clone()));
            collision.insert("sources".to_string(), Value::Array(sources));
            collisions.push(Value::Object(collision));
        }
        if let Some(problem) = ferris_core::ui_extensions::dashboard_route_problem(route) {
            let mut item = ferris_core::Map::new();
            item.insert("route".to_string(), Value::string(route.clone()));
            item.insert("reason".to_string(), Value::string(problem.to_string()));
            reserved.push(Value::Object(item));
        }
    }
    entries.sort_by(|left, right| {
        left.get("route")
            .and_then(Value::as_str)
            .cmp(&right.get("route").and_then(Value::as_str))
    });
    collisions.sort_by_key(|collision| {
        collision
            .get("route")
            .and_then(Value::as_str)
            .map(str::to_string)
    });
    reserved.sort_by_key(|item| {
        item.get("route")
            .and_then(Value::as_str)
            .map(str::to_string)
    });

    let mut inventory = ferris_core::Map::new();
    inventory.insert("routes".to_string(), Value::Array(entries));
    inventory.insert("collisions".to_string(), Value::Array(collisions));
    inventory.insert("reserved".to_string(), Value::Array(reserved));
    Ok(Value::Object(inventory))
}

fn require_flag(enabled: bool, action: &str, form: &WebForm) -> Result<()> {
    if enabled {
        return Ok(());
    }
    Err(Error::Authz(AuthzError::PermissionDenied {
        action: action.to_string(),
        resource: form.name.clone(),
    }))
}

fn owns(document: &Value, user: &User) -> bool {
    document.get("owner").and_then(Value::as_str) == Some(user.id.as_str())
}

#[allow(clippy::result_large_err)] // `Error` is the crate-wide type; boxing it would leak into every caller.
async fn owned_submission(pool: &Db, user: &User, form: &WebForm, name: &str) -> Result<Value> {
    let document =
        ferris_document::with_user(Some(user.clone()), DocStore::get(pool, &form.doctype, name))
            .await?;
    if !owns(&document, user) {
        // Deliberately the same deny a missing read returns: an existence
        // oracle over somebody else's submission is not useful to the portal.
        return Err(Error::Authz(AuthzError::PermissionDenied {
            action: "read".to_string(),
            resource: format!("{} {name}", form.doctype),
        }));
    }
    Ok(document)
}

/// Read every row of `doctype` as the public site principal.
///
/// The CMS catalogues are small and are read to build a sitemap/inventory, not
/// to serve caller data; the engine's read scope is bypassed explicitly, the
/// same way the route resolver reads a published page.
#[allow(clippy::result_large_err)] // `Error` is the crate-wide type; boxing it would leak into every caller.
async fn list_rows(pool: &Db, doctype: &str) -> Result<Vec<Value>> {
    let meta = ferris_api::effective_meta(pool, doctype).await?;
    let series = meta
        .as_ref()
        .map(|meta| meta.naming_series.clone())
        .unwrap_or_default();
    let mut context = ferris_document::EngineContext::new(doctype, series).allow_anonymous(true);
    if let Some(meta) = &meta {
        context = context.with_meta(meta);
    }
    let query = ListQuery {
        limit: Some(MAX_ROUTE_ROWS),
        order_by: Some("route asc".to_string()),
        ..Default::default()
    };
    let (rows, _) = ferris_document::DocumentEngine::new(pool.clone())
        .list(&context, &query)
        .await?;
    Ok(rows)
}

#[cfg(test)]
mod tests {
    use ferris_core::User;
    use ferris_schema::{DoctypeMeta, FieldMeta, RolePermission};

    use super::*;

    const DOCTYPE: &str = "Portal Probe";

    fn probe_meta() -> DoctypeMeta {
        DoctypeMeta::new(DOCTYPE, "Website")
            .title_field("title")
            .field(FieldMeta::data("title").label("Title").required())
            .field(FieldMeta::data("note").label("Note"))
            .permission(RolePermission::new("Probe User").read().write().create())
    }

    fn register_probe() {
        ferris_schema::register_doctype(probe_meta());
    }

    /// The portal tests exercise the **owner** rule and the form flags, so the
    /// caller is a `System Manager`: the ad-hoc `Probe` meta is registered in
    /// this crate's test binary, where `ferris-api`'s boot-time `DocPerm`
    /// installation does not run. The engine's own role rules are covered by
    /// `ferris-api`'s store tests; here a manager makes the write succeed and
    /// leaves the `owner` columns and the flags as the only gates under test.
    fn user(id: &str) -> User {
        let mut user = User::system_user(id.to_string(), id.to_string());
        user.id = id.to_string();
        user.roles = vec![ferris_core::permissions::SYSTEM_MANAGER_ROLE.to_string()];
        user
    }

    fn form(show_list: bool, allow_edit: bool) -> WebForm {
        let mut form = WebForm::new(
            "Probe form",
            DOCTYPE,
            vec![
                super::super::WebFormField::new("title", "Title", "Data").required(),
                super::super::WebFormField::new("note", "Note", "Data"),
            ],
        );
        form.show_list = show_list;
        form.allow_edit = allow_edit;
        form
    }

    async fn create(pool: &Db, owner: &User, title: &str) -> String {
        let value = ferris_document::with_user(
            Some(owner.clone()),
            DocStore::create(
                pool,
                DOCTYPE,
                ferris_core::value!({ "title": title, "note": "n" }),
            ),
        )
        .await
        .expect("the probe document is stored");
        value
            .get("name")
            .and_then(Value::as_str)
            .expect("a name")
            .to_string()
    }

    #[tokio::test]
    async fn the_portal_only_lists_the_callers_documents() {
        register_probe();
        let pool = ferris_db::memory_db().await.expect("memory db");
        let alice = user("alice@probe.test");
        let bob = user("bob@probe.test");
        create(&pool, &alice, "Alice").await;
        create(&pool, &bob, "Bob").await;

        let listed = list_submissions(&pool, &alice, &form(true, true))
            .await
            .expect("the list answers");
        assert_eq!(listed.len(), 1);
        assert_eq!(
            listed[0].get("owner").and_then(Value::as_str),
            Some(alice.id.as_str())
        );
        assert!(
            list_submissions(&pool, &alice, &form(false, true))
                .await
                .is_err(),
            "show_list off denies the list"
        );
    }

    #[tokio::test]
    async fn a_foreign_submission_is_denied_and_edit_requires_the_flag() {
        register_probe();
        let pool = ferris_db::memory_db().await.expect("memory db");
        let alice = user("alice2@probe.test");
        let bob = user("bob2@probe.test");
        let name = create(&pool, &alice, "Mine").await;

        assert!(
            get_submission(&pool, &bob, &form(true, true), &name)
                .await
                .is_err(),
            "another owner cannot read it"
        );
        assert!(
            get_submission(&pool, &alice, &form(true, false), &name)
                .await
                .is_err()
        );

        let updated = update_submission(
            &pool,
            &alice,
            &form(true, true),
            &name,
            &ferris_core::value!({ "note": "edited" }),
        )
        .await
        .expect("the owner updates their document");
        assert_eq!(updated.get("note").and_then(Value::as_str), Some("edited"));
        assert!(
            update_submission(
                &pool,
                &alice,
                &form(true, true),
                &name,
                &ferris_core::value!({ "owner": "bob2@probe.test" }),
            )
            .await
            .is_err(),
            "an engine-owned column is not a form field"
        );
    }

    #[tokio::test]
    async fn allow_multiple_false_rejects_the_second_submission() {
        register_probe();
        let pool = ferris_db::memory_db().await.expect("memory db");
        let alice = user("alice3@probe.test");
        let mut form = form(true, true);
        form.allow_multiple = false;
        form.submit(
            &pool,
            Some(&alice),
            &ferris_core::value!({ "title": "First" }),
        )
        .await
        .expect("the first submission is stored");
        assert!(
            form.submit(
                &pool,
                Some(&alice),
                &ferris_core::value!({ "title": "Second" }),
            )
            .await
            .is_err(),
            "allow_multiple = false rejects the repeat"
        );

        form.allow_multiple = true;
        form.submit(
            &pool,
            Some(&alice),
            &ferris_core::value!({ "title": "Second" }),
        )
        .await
        .expect("allow_multiple = true accepts it");
    }

    #[tokio::test]
    async fn the_route_inventory_reports_collisions_and_reserved_prefixes() {
        crate::doctypes::register_doctypes();
        let pool = ferris_db::memory_db().await.expect("memory db");
        let engine = ferris_document::DocumentEngine::new(pool.clone());
        for (doctype, meta, route) in [
            ("Web Page", crate::doctypes::web_page_meta(), "/collision"),
            ("Web Form", crate::doctypes::web_form_meta(), "/collision"),
        ] {
            let ctx = ferris_document::EngineContext::new(doctype, "")
                .with_meta(&meta)
                .allow_anonymous(true);
            let mut data = ferris_core::Map::new();
            data.insert("route".to_string(), Value::string(route));
            data.insert("title".to_string(), Value::string("Row"));
            data.insert("published".to_string(), Value::Bool(true));
            if doctype == "Web Form" {
                data.insert("doc_type".to_string(), Value::string(DOCTYPE));
            }
            engine
                .create(&ctx, Value::Object(data))
                .await
                .expect("the CMS row is stored");
        }

        let inventory = route_inventory(&pool).await.expect("inventory");
        let collisions = inventory
            .get("collisions")
            .and_then(Value::as_array)
            .expect("collisions");
        assert_eq!(collisions.len(), 1);
        assert!(
            collisions[0]
                .get("sources")
                .and_then(Value::as_array)
                .is_some_and(|sources| sources.len() == 2)
        );
    }
}
