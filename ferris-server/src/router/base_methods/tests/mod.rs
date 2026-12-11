//! The framework base methods: registration, a success path and the permission
//! refusal each handler must not bypass.
//!
//! The schema registry and the permission engine are process-global, so every
//! test here holds one lock and restores the engine it replaced.

#[cfg(feature = "wasm")]
use ferris_api::MethodHandler;
use ferris_api::{ApiState, DocStore, MethodRegistry};
#[cfg(feature = "wasm")]
use ferris_core::Result;
use ferris_core::permissions::{PermissionEngine, set_global_engine};
use ferris_core::{Error, User, Value};
use ferris_document::with_user;
use ferris_schema::{DoctypeMeta, FieldMeta};
use serde_json::json;

use super::*;

const PROBE: &str = "Base Method Probe";
const TEST_WORKSPACE: &str = "base-method-workspace";

struct Guard {
    _serialise: crate::test_scope::ScopeGuard,
    previous: PermissionEngine,
}

impl Drop for Guard {
    fn drop(&mut self) {
        set_global_engine(self.previous.clone());
    }
}

async fn isolated() -> (ApiState, Guard) {
    let serialise = crate::test_scope::lock();
    let previous = ferris_core::permissions::global_engine_ref()
        .read()
        .unwrap_or_else(std::sync::PoisonError::into_inner)
        .clone();
    // A clean engine is default-deny: only the superuser bypass and an owner
    // rule can grant anything, which is exactly what the denial cases need.
    set_global_engine(PermissionEngine::default());
    register_catalog();
    let pool = ferris_db::memory_db().await.expect("memory db");
    (
        ApiState::new(pool),
        Guard {
            _serialise: serialise,
            previous,
        },
    )
}

fn register_catalog() {
    ferris_schema::doctypes::register_doctypes();
    ferris_api::register_core_doctypes();
    ferris_schema::register_doctype(
        DoctypeMeta::new(PROBE, "test")
            .title_field("title")
            .in_global_search()
            .allow_import()
            .allow_export()
            .field(FieldMeta::data("title").label("Title"))
            .field(FieldMeta::data("stamp").label("Stamp").read_only()),
    );
    let _ = ferris_core::workspaces::WorkspaceSet::default()
        .workspace(ferris_core::workspaces::WorkspaceSpec::new(
            TEST_WORKSPACE,
            "Base Method Workspace",
        ))
        .register("base-method-tests");
}

fn admin() -> User {
    let mut user = User::system_user("admin@base.test".to_string(), "Admin".to_string());
    user.roles = vec![ferris_core::permissions::SYSTEM_MANAGER_ROLE.to_string()];
    user
}

fn outsider(id: &str) -> User {
    let mut user = User::system_user(format!("{id}@base.test"), id.to_string());
    user.roles.clear();
    user
}

async fn create_probe(api: &ApiState) -> String {
    let document = with_user(Some(admin()), async {
        DocStore::create(
            &api.pool,
            PROBE,
            Value::from_json(json!({ "name": "BASE-1", "title": "Findable", "stamp": "v1" })),
        )
        .await
    })
    .await
    .expect("probe document");
    document
        .get("name")
        .and_then(Value::as_str)
        .expect("created name")
        .to_string()
}

fn registry(api: &ApiState) -> MethodRegistry {
    let methods = MethodRegistry::new();
    install_core(&methods, api);
    methods
}

async fn as_user(
    methods: &MethodRegistry,
    name: &str,
    params: serde_json::Value,
    user: Option<User>,
) -> Result<Value> {
    match user {
        Some(user) => with_user(Some(user), methods.call(name, Value::from_json(params))).await,
        None => methods.call(name, Value::from_json(params)).await,
    }
}

fn status(error: Error) -> u16 {
    ferris_api::router::error_response(error).status().as_u16()
}

#[tokio::test]
async fn every_base_method_is_registered() {
    let (api, _guard) = isolated().await;
    let methods = registry(&api);
    for name in [
        SEARCH_METHOD,
        WORKSPACE_LIST_METHOD,
        WORKSPACE_GET_METHOD,
        DATA_EXPORT_METHOD,
        DATA_IMPORT_METHOD,
        DATA_VERSIONS_METHOD,
        DATA_RESTORE_METHOD,
        DATA_ACTIVITY_METHOD,
        TOUR_LIST_METHOD,
        COLLAB_COMMENT_METHOD,
        COLLAB_COMMENTS_METHOD,
        COLLAB_SHARE_METHOD,
        COLLAB_ASSIGN_METHOD,
        COLLAB_ATTACHMENTS_METHOD,
    ] {
        assert!(methods.contains(name), "{name} was not registered");
        assert_eq!(
            methods.owners(name),
            vec!["base".to_string()],
            "{name} is not a base"
        );
    }

    #[cfg(feature = "report")]
    for name in [REPORT_LIST_METHOD, REPORT_RUN_METHOD] {
        assert!(methods.contains(name), "{name} was not registered");
        assert_eq!(
            methods.owners(name),
            vec!["base".to_string()],
            "{name} is not a base"
        );
    }
}

#[tokio::test]
async fn search_query_is_bounded_and_403_without_an_ambient_user() {
    let (api, _guard) = isolated().await;
    let methods = registry(&api);
    create_probe(&api).await;

    let found = as_user(
        &methods,
        SEARCH_METHOD,
        json!({ "q": "Findable", "limit": 5 }),
        Some(admin()),
    )
    .await
    .expect("search runs");
    assert!(
        found.as_array().is_some_and(|rows| rows
            .iter()
            .any(|row| row.get("doctype").and_then(Value::as_str) == Some(PROBE))),
        "{found:?}"
    );

    let denied = as_user(&methods, SEARCH_METHOD, json!({ "q": "Findable" }), None)
        .await
        .expect_err("anonymous callers are refused by policy");
    assert_eq!(status(denied), 403);
}

#[tokio::test]
async fn workspace_list_and_get_only_see_visible_pages() {
    let (api, _guard) = isolated().await;
    let methods = registry(&api);
    let report = ferris_api::workspace_store::seed_workspaces(&api.pool).await;
    assert!(report.warnings.is_empty(), "{:?}", report.warnings);

    let listed = as_user(&methods, WORKSPACE_LIST_METHOD, json!({}), Some(admin()))
        .await
        .expect("workspaces list");
    assert!(
        listed.as_array().is_some_and(|rows| rows
            .iter()
            .any(|row| row.get("name").and_then(Value::as_str) == Some(TEST_WORKSPACE))),
        "{listed:?}"
    );

    let page = as_user(
        &methods,
        WORKSPACE_GET_METHOD,
        json!({ "name": TEST_WORKSPACE }),
        Some(admin()),
    )
    .await
    .expect("workspace get");
    assert_eq!(
        page.get("name").and_then(Value::as_str),
        Some(TEST_WORKSPACE)
    );

    let missing = as_user(
        &methods,
        WORKSPACE_GET_METHOD,
        json!({ "name": "does-not-exist" }),
        Some(admin()),
    )
    .await
    .expect_err("a missing page is not found");
    assert_eq!(status(missing), 404);

    let denied = as_user(&methods, WORKSPACE_LIST_METHOD, json!({}), None)
        .await
        .expect_err("anonymous callers are refused by policy");
    assert_eq!(status(denied), 403);
}

#[tokio::test]
async fn data_export_and_import_require_their_permissions() {
    let (api, _guard) = isolated().await;
    let methods = registry(&api);
    create_probe(&api).await;

    let exported = as_user(
        &methods,
        DATA_EXPORT_METHOD,
        json!({ "doctype": PROBE, "format": "csv", "limit": 10 }),
        Some(admin()),
    )
    .await
    .expect("export runs");
    assert_eq!(exported.get("format").and_then(Value::as_str), Some("csv"));
    assert!(
        exported
            .get("csv")
            .and_then(Value::as_str)
            .is_some_and(|csv| csv.starts_with("name,")),
        "{exported:?}"
    );

    let report = as_user(
        &methods,
        DATA_IMPORT_METHOD,
        json!({
            "doctype": PROBE,
            "rows": [{ "name": "BASE-2", "title": "Imported" }],
        }),
        Some(admin()),
    )
    .await
    .expect("import runs");
    assert_eq!(report.get("inserted").and_then(Value::as_i64), Some(1));

    let denied = as_user(
        &methods,
        DATA_EXPORT_METHOD,
        json!({ "doctype": PROBE }),
        Some(outsider("reader")),
    )
    .await
    .expect_err("Export is required");
    assert_eq!(status(denied), 403);

    let denied = as_user(
        &methods,
        DATA_IMPORT_METHOD,
        json!({ "doctype": PROBE, "rows": [] }),
        Some(outsider("importer")),
    )
    .await
    .expect_err("Import is required");
    assert_eq!(status(denied), 403);
}

async fn update_probe(api: &ApiState, name: &str, title: &str, stamp: &str) {
    with_user(Some(admin()), async {
        DocStore::update(
            &api.pool,
            PROBE,
            name,
            Value::from_json(json!({ "title": title, "stamp": stamp })),
        )
        .await
        .expect("probe update");
    })
    .await;
}

#[tokio::test]
async fn data_versions_returns_the_history_with_read_permission() {
    let (api, _guard) = isolated().await;
    let methods = registry(&api);
    let name = create_probe(&api).await;
    update_probe(&api, &name, "Second", "v2").await;

    let history = as_user(
        &methods,
        DATA_VERSIONS_METHOD,
        json!({ "doctype": PROBE, "name": name }),
        Some(admin()),
    )
    .await
    .expect("versions run");
    assert_eq!(history.get("doctype").and_then(Value::as_str), Some(PROBE));
    assert_eq!(
        history.get("name").and_then(Value::as_str),
        Some(name.as_str())
    );
    assert_eq!(
        history.get("can_write").and_then(Value::as_bool),
        Some(true)
    );
    let versions = history
        .get("versions")
        .and_then(Value::as_array)
        .expect("versions array");
    assert_eq!(versions.len(), 2, "create and update: {history:?}");
    // Newest first.
    assert_eq!(versions[0].get("version").and_then(Value::as_i64), Some(2));
    assert_eq!(
        versions[0].get("change_type").and_then(Value::as_str),
        Some("Update")
    );
    // The read-only field is not a user edit and is filtered from the diff.
    assert_eq!(
        versions[0]
            .get("changed_fields")
            .and_then(Value::as_array)
            .cloned(),
        Some(vec![Value::from("title")])
    );

    let denied = as_user(
        &methods,
        DATA_VERSIONS_METHOD,
        json!({ "doctype": PROBE, "name": name }),
        Some(outsider("history")),
    )
    .await
    .expect_err("Read is required");
    assert_eq!(status(denied), 403);

    let missing = as_user(
        &methods,
        DATA_VERSIONS_METHOD,
        json!({ "doctype": PROBE, "name": "NOPE" }),
        Some(admin()),
    )
    .await
    .expect_err("a missing document is not found");
    assert_eq!(status(missing), 404);
}

#[tokio::test]
async fn data_restore_applies_the_snapshot_and_records_a_new_version() {
    let (api, _guard) = isolated().await;
    let methods = registry(&api);
    let name = create_probe(&api).await;
    update_probe(&api, &name, "Second", "v2").await;

    let before = as_user(
        &methods,
        DATA_VERSIONS_METHOD,
        json!({ "doctype": PROBE, "name": name }),
        Some(admin()),
    )
    .await
    .expect("versions run");
    let tip = before
        .get("versions")
        .and_then(Value::as_array)
        .and_then(|versions| versions.first())
        .and_then(|version| version.get("version"))
        .and_then(Value::as_i64)
        .expect("tip version");

    let restored = as_user(
        &methods,
        DATA_RESTORE_METHOD,
        json!({ "doctype": PROBE, "name": name, "version": 1 }),
        Some(admin()),
    )
    .await
    .expect("restore runs");
    assert_eq!(
        restored.get("restored_version").and_then(Value::as_i64),
        Some(1)
    );
    let new_version = restored
        .get("version")
        .and_then(Value::as_i64)
        .expect("new version");
    assert!(
        new_version > tip,
        "a restore records a new version ({new_version} vs {tip})"
    );
    assert_eq!(
        restored
            .get("document")
            .and_then(|document| document.get("title"))
            .and_then(Value::as_str),
        Some("Findable"),
        "the old snapshot is applied: {restored:?}"
    );

    let after = as_user(
        &methods,
        DATA_VERSIONS_METHOD,
        json!({ "doctype": PROBE, "name": name }),
        Some(admin()),
    )
    .await
    .expect("versions run after restore");
    let versions = after
        .get("versions")
        .and_then(Value::as_array)
        .expect("versions array");
    assert_eq!(versions.len(), 3, "the restore added one row: {after:?}");
    // The engine records the restore as the write it is; there is no parallel
    // `Restore` writer in this layer.
    assert_eq!(
        versions[0].get("change_type").and_then(Value::as_str),
        Some("Update")
    );
    assert_eq!(
        versions[0].get("version").and_then(Value::as_i64),
        Some(new_version)
    );

    let denied = as_user(
        &methods,
        DATA_RESTORE_METHOD,
        json!({ "doctype": PROBE, "name": name, "version": 1 }),
        Some(outsider("restorer")),
    )
    .await
    .expect_err("Write is required");
    assert_eq!(status(denied), 403);

    let missing = as_user(
        &methods,
        DATA_RESTORE_METHOD,
        json!({ "doctype": PROBE, "name": "NOPE", "version": 1 }),
        Some(admin()),
    )
    .await
    .expect_err("a missing document is not found");
    assert_eq!(status(missing), 404);
}

#[tokio::test]
async fn data_activity_uses_the_read_gate_and_hides_read_only_fields() {
    let (api, _guard) = isolated().await;
    let methods = registry(&api);
    let name = create_probe(&api).await;
    update_probe(&api, &name, "Second", "v2").await;
    // A write that only moves the read-only field leaves no visible edit and
    // must not surface as a mysterious "updated" event.
    update_probe(&api, &name, "Second", "v3").await;

    let feed = as_user(
        &methods,
        DATA_ACTIVITY_METHOD,
        json!({ "doctype": PROBE, "name": name }),
        Some(admin()),
    )
    .await
    .expect("activity runs");
    let entries = feed.as_array().expect("activity array");
    assert_eq!(entries.len(), 2, "create + one visible update: {feed:?}");
    assert_eq!(
        entries[0].get("kind").and_then(Value::as_str),
        Some("create")
    );
    assert_eq!(
        entries[1].get("kind").and_then(Value::as_str),
        Some("update")
    );
    let fields = entries[1]
        .get("fields")
        .and_then(Value::as_array)
        .expect("changed fields");
    assert_eq!(fields, &vec![Value::from("title")]);
    assert!(
        !feed.to_json().to_string().contains("\"stamp\""),
        "read-only fields never decorate the feed: {feed:?}"
    );

    let denied = as_user(
        &methods,
        DATA_ACTIVITY_METHOD,
        json!({ "doctype": PROBE, "name": name }),
        Some(outsider("reader")),
    )
    .await
    .expect_err("Read is required");
    assert_eq!(status(denied), 403);

    let missing = as_user(
        &methods,
        DATA_ACTIVITY_METHOD,
        json!({ "doctype": PROBE, "name": "NOPE" }),
        Some(admin()),
    )
    .await
    .expect_err("a missing document is not found");
    assert_eq!(status(missing), 404);
}

#[tokio::test]
async fn tour_list_reads_the_stored_tours() {
    let (api, _guard) = isolated().await;
    let methods = registry(&api);
    with_user(Some(admin()), async {
        DocStore::create(
            &api.pool,
            "Form Tour",
            Value::from_json(json!({
                "title": "Probe tour",
                "reference_doctype": PROBE,
                // A tour without steps is invalid: the read path drops it
                // before it reaches the Desk, so the fixture has to be a real
                // one-step tour over a field the probe declares.
                "steps": [{ "fieldname": "title", "title": "Title" }],
            })),
        )
        .await
        .expect("form tour");
    })
    .await;

    let tours = as_user(
        &methods,
        TOUR_LIST_METHOD,
        json!({ "doctype": PROBE }),
        Some(admin()),
    )
    .await
    .expect("tours list");
    assert!(
        tours
            .get("tours")
            .and_then(Value::as_array)
            .is_some_and(|tours| !tours.is_empty()),
        "{tours:?}"
    );

    let denied = as_user(
        &methods,
        TOUR_LIST_METHOD,
        json!({ "doctype": PROBE }),
        None,
    )
    .await
    .expect_err("anonymous callers are refused by policy");
    assert_eq!(status(denied), 403);
}

#[tokio::test]
async fn collaboration_methods_use_the_document_permissions() {
    let (api, _guard) = isolated().await;
    let methods = registry(&api);
    let name = create_probe(&api).await;

    let comment = as_user(
        &methods,
        COLLAB_COMMENT_METHOD,
        json!({ "doctype": PROBE, "name": name, "body": "hello" }),
        Some(admin()),
    )
    .await
    .expect("comment added");
    assert_eq!(comment.get("body").and_then(Value::as_str), Some("hello"));

    let comments = as_user(
        &methods,
        COLLAB_COMMENTS_METHOD,
        json!({ "doctype": PROBE, "name": name }),
        Some(admin()),
    )
    .await
    .expect("comments listed");
    assert_eq!(comments.as_array().map(Vec::len), Some(1));

    let assignment = as_user(
        &methods,
        COLLAB_ASSIGN_METHOD,
        json!({
            "doctype": PROBE,
            "name": name,
            "user": "worker@base.test",
        }),
        Some(admin()),
    )
    .await
    .expect("assigned");
    assert_eq!(
        assignment.get("assigned_to").and_then(Value::as_str),
        Some("worker@base.test")
    );

    let share = as_user(
        &methods,
        COLLAB_SHARE_METHOD,
        json!({
            "doctype": PROBE,
            "name": name,
            "user": "shared@base.test",
            "read": true,
        }),
        Some(admin()),
    )
    .await
    .expect("shared");
    assert_eq!(
        share.get("user").and_then(Value::as_str),
        Some("shared@base.test")
    );

    let attachment = as_user(
        &methods,
        COLLAB_ATTACHMENTS_METHOD,
        json!({
            "doctype": PROBE,
            "name": name,
            "action": "add",
            "file_name": "report.pdf",
            "file_url": "/files/report.pdf",
            "file_size": 12,
        }),
        Some(admin()),
    )
    .await
    .expect("attachment added");
    let attachment_id = attachment
        .get("id")
        .and_then(Value::as_str)
        .expect("attachment id")
        .to_string();
    let attachments = as_user(
        &methods,
        COLLAB_ATTACHMENTS_METHOD,
        json!({ "doctype": PROBE, "name": name }),
        Some(admin()),
    )
    .await
    .expect("attachments listed");
    assert_eq!(attachments.as_array().map(Vec::len), Some(1));
    as_user(
        &methods,
        COLLAB_ATTACHMENTS_METHOD,
        json!({
            "doctype": PROBE,
            "name": name,
            "action": "remove",
            "id": attachment_id,
        }),
        Some(admin()),
    )
    .await
    .expect("attachment removed");

    // No role, no ownership: the document read gate is the same one the engine
    // applies to `/api/engagement`.
    let intruder = outsider("intruder");
    let denied = as_user(
        &methods,
        COLLAB_COMMENTS_METHOD,
        json!({ "doctype": PROBE, "name": name }),
        Some(intruder.clone()),
    )
    .await
    .expect_err("reading comments needs Read on the document");
    assert_eq!(status(denied), 403);

    let denied = as_user(
        &methods,
        COLLAB_ASSIGN_METHOD,
        json!({ "doctype": PROBE, "name": name, "user": "intruder@base.test" }),
        Some(intruder),
    )
    .await
    .expect_err("assigning needs Write on the document");
    assert_eq!(status(denied), 403);

    let denied = as_user(
        &methods,
        COLLAB_COMMENT_METHOD,
        json!({ "doctype": PROBE, "name": name, "body": "not allowed" }),
        Some(outsider("commenter")),
    )
    .await
    .expect_err("commenting needs Read on the document");
    assert_eq!(status(denied), 403);

    let denied = as_user(
        &methods,
        COLLAB_SHARE_METHOD,
        json!({
            "doctype": PROBE,
            "name": name,
            "user": "second@base.test",
        }),
        Some(outsider("sharer")),
    )
    .await
    .expect_err("sharing needs Share on the document");
    assert_eq!(status(denied), 403);

    let denied = as_user(
        &methods,
        COLLAB_ATTACHMENTS_METHOD,
        json!({ "doctype": PROBE, "name": name }),
        Some(outsider("attacher")),
    )
    .await
    .expect_err("listing attachments needs Read on the document");
    assert_eq!(status(denied), 403);
}

#[cfg(feature = "email")]
mod email;
#[cfg(feature = "report")]
mod report;

/// `data::call-method` is an explicit `super`: the guest must override the
/// name, and the bridge then runs the framework base below its own entry. This
/// pins the WASM side of the contract without adding a WIT function.
#[cfg(feature = "wasm")]
#[tokio::test]
async fn the_wasm_bridge_reaches_a_base_method_through_an_override() {
    use async_trait::async_trait;

    struct AppOverride;

    #[async_trait]
    impl MethodHandler for AppOverride {
        async fn call(&self, _params: Value) -> Result<Value> {
            Ok(Value::Null)
        }

        fn owner(&self) -> Option<&str> {
            Some("probe-app")
        }
    }

    let (api, _guard) = isolated().await;
    let methods = registry(&api);
    methods.declare(SEARCH_METHOD, std::sync::Arc::new(AppOverride));
    super::super::method_bridge::install(methods.clone());

    let resolver = ferris_wasm::method_resolver().expect("the bridge installs a resolver");
    let raw = with_user(Some(admin()), async {
        resolver
            .call_next("probe-app", SEARCH_METHOD, r#"{"q":"","limit":1}"#)
            .await
    })
    .await
    .expect("the base method answers through the bridge");
    let parsed: serde_json::Value = serde_json::from_str(&raw).expect("JSON answer");
    assert_eq!(parsed, serde_json::json!([]));
}

/// The three document-history bases are reachable from a guest through
/// `data::call-method`: the app overrides each name, and the bridge resolves
/// the framework handler underneath it.
#[cfg(feature = "wasm")]
#[tokio::test]
async fn the_wasm_bridge_reaches_versions_activity_and_restore() {
    use async_trait::async_trait;

    struct AppOverride;

    #[async_trait]
    impl MethodHandler for AppOverride {
        async fn call(&self, _params: Value) -> Result<Value> {
            Ok(Value::Null)
        }

        fn owner(&self) -> Option<&str> {
            Some("probe-app")
        }
    }

    let (api, _guard) = isolated().await;
    let methods = registry(&api);
    let name = create_probe(&api).await;
    update_probe(&api, &name, "Second", "v2").await;
    for method in [
        DATA_VERSIONS_METHOD,
        DATA_RESTORE_METHOD,
        DATA_ACTIVITY_METHOD,
    ] {
        methods.declare(method, std::sync::Arc::new(AppOverride));
    }
    super::super::method_bridge::install(methods.clone());

    let resolver = ferris_wasm::method_resolver().expect("the bridge installs a resolver");
    let versions_params = json!({ "doctype": PROBE, "name": name }).to_string();
    let restore_params = json!({ "doctype": PROBE, "name": name, "version": 1 }).to_string();
    let activity_params = versions_params.clone();
    with_user(Some(admin()), async {
        let history = resolver
            .call_next("probe-app", DATA_VERSIONS_METHOD, &versions_params)
            .await
            .expect("data.versions answers through the bridge");
        assert!(history.contains("\"versions\""), "{history}");

        let feed = resolver
            .call_next("probe-app", DATA_ACTIVITY_METHOD, &activity_params)
            .await
            .expect("data.activity answers through the bridge");
        assert!(feed.contains("\"kind\""), "{feed}");

        let restored = resolver
            .call_next("probe-app", DATA_RESTORE_METHOD, &restore_params)
            .await
            .expect("data.restore answers through the bridge");
        assert!(restored.contains("\"restored_version\":1"), "{restored}");
    })
    .await;
}
