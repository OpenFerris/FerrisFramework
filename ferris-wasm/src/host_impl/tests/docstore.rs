//! `docstore`/`session` behaviour: upsert, count, aggregate and authorization.

use super::super::RealHostApi;
use super::super::http::HttpPolicy;
use super::helpers::{admin, memory_pool, plain_user, test_host};
use crate::host::{
    DocAggregateRow, DocAggregateSpec, DocFilter, DocOp, ListDocsQuery, WriteDisposition,
};
use ferris_core::hooks::{DocumentHook, HookContext, HookPoint, HookRegistry};
use ferris_document::engine::{DocumentEngine, EngineContext, ListQuery};
use parking_lot::Mutex;
use std::collections::HashMap;
use std::sync::Arc;

/// §C2 regression: an in-app notification sent by a plugin must land in the
/// same `Notification` doctype the Desk feed reads. The engine's `Create`
/// check refuses `User::guest()`, so the host has to persist as the system
/// service principal — the twin of the API layer's
/// `panel::push_notification`. Pre-fix the WIT bridge reported success
/// while the engine dropped every notification at the permission gate.
#[tokio::test]
async fn notify_in_app_persists_as_a_notification_doc() {
    let pool = memory_pool().await;
    let host = RealHostApi {
        engine: DocumentEngine::new(pool.clone()),
        pool: pool.clone(),
        job_queue: Arc::new(Mutex::new(None)),
        scheduler_runtime: Arc::new(Mutex::new(None)),
        streams: Mutex::new(HashMap::new()),
        stream_buffers: Mutex::new(HashMap::new()),
        current_user: Mutex::new(None),
        context: Mutex::new(crate::host::ExecutionContext::default()),
        request_context: Mutex::new(crate::host::RequestContext::default()),
        certificate_service: Mutex::new(false),
        http: HttpPolicy::from_env(),
    };

    host.notify_in_app_async("admin@local", "Nueva alerta", "mensaje de verificacion")
        .await
        .expect("the in-app notification must persist, not be dropped");

    // The Desk feed reads it back as a `Notification` doc for the recipient.
    let engine = DocumentEngine::new(pool);
    let mut ctx = EngineContext::new("Notification", "");
    ctx.user = Some(RealHostApi::notification_service_user());
    let mut query = ListQuery::default();
    query.limit = Some(20);
    let (docs, total) = engine.list(&ctx, &query).await.expect("feed list");
    assert_eq!(
        total, 1,
        "/notify must persist exactly one Notification doc"
    );
    assert_eq!(docs.len(), 1);
    assert_eq!(
        docs[0].get("title").and_then(|v| v.as_str()),
        Some("Nueva alerta")
    );
    assert_eq!(
        docs[0].get("user").and_then(|v| v.as_str()),
        Some("admin@local")
    );
}

/// `data.list-json` is the advanced list: OR groups, full-text search and the
/// same pagination envelope `POST /api/resource/{doctype}/list` serves.
///
/// The assertion on `total` (not just the page length) is the point: the JSON
/// path must delegate to the one list runner, not page a truncated set.
#[tokio::test]
#[allow(clippy::large_futures)] // the list runner is deliberately a full store call
async fn list_docs_json_supports_or_search_and_pagination() {
    let host = test_host(memory_pool().await);
    for (name, title, region) in [
        ("P-1", "alpha", "east"),
        ("P-2", "beta", "east"),
        ("P-3", "alpha", "west"),
        ("P-4", "gamma", "west"),
    ] {
        host.docstore_create(
            "Probe",
            &format!(r#"{{"name":"{name}","title":"{title}","region":"{region}"}}"#),
        )
        .await
        .expect("seed row");
    }

    // OR group: `title=alpha` OR `region=west`.
    let body = serde_json::json!({
        "limit_start": 0,
        "limit_page_length": 20,
        "filters": r#"[["title","equals","alpha",false],["region","equals","west",true]]"#,
    });
    let raw = host
        .docstore_list_json("Probe", &body.to_string())
        .await
        .expect("OR list");
    let response: serde_json::Value = serde_json::from_str(&raw).expect("json response");
    assert_eq!(response["total"], 3, "P-1, P-3 and P-4 match the OR");
    assert_eq!(response["data"].as_array().map(Vec::len), Some(3));

    // Search: case-insensitive substring over the document.
    let raw = host
        .docstore_list_json("Probe", r#"{"limit_page_length":20,"search":"ALPHA"}"#)
        .await
        .expect("search list");
    let response: serde_json::Value = serde_json::from_str(&raw).expect("json response");
    assert_eq!(response["total"], 2, "search finds both alpha rows");

    // Pagination: the page holds the window; `total` still counts every match.
    let raw = host
        .docstore_list_json(
            "Probe",
            r#"{"limit_start":2,"limit_page_length":2,"order_by":"name asc"}"#,
        )
        .await
        .expect("paginated list");
    let response: serde_json::Value = serde_json::from_str(&raw).expect("json response");
    assert_eq!(response["total"], 4);
    assert_eq!(response["page"], 2);
    assert_eq!(response["page_size"], 2);
    assert_eq!(response["offset"], 2);
    assert_eq!(response["data"].as_array().map(Vec::len), Some(2));
}

/// The JSON list runs through the same permission policy as the typed one: a
/// caller without a read grant sees no rows, not the administrator's rows.
#[tokio::test]
#[allow(clippy::large_futures)]
async fn list_docs_json_is_filtered_by_the_caller_permissions() {
    let host = test_host(memory_pool().await);
    host.docstore_create("Probe", r#"{"name":"P-1","title":"secret"}"#)
        .await
        .expect("seed row");

    host.set_current_user(Some(plain_user("stranger@local")));
    let raw = host
        .docstore_list_json("Probe", r#"{"limit_page_length":20}"#)
        .await
        .expect("the query itself is allowed");
    let response: serde_json::Value = serde_json::from_str(&raw).expect("json response");
    assert_eq!(response["total"], 0, "no DocPerm means no row");
    assert_eq!(response["data"].as_array().map(Vec::len), Some(0));
}

/// A request that is not `ListRequest` JSON is the typed validation failure,
/// never an empty page.
#[tokio::test]
#[allow(clippy::large_futures)]
async fn list_docs_json_rejects_invalid_json() {
    let host = test_host(memory_pool().await);
    let error = host
        .docstore_list_json("Probe", "{not json")
        .await
        .expect_err("malformed JSON must fail");
    assert!(
        matches!(
            crate::host::classify_host_error(&error),
            crate::host::HostError::ValidationFailed(_)
        ),
        "expected validation-failed, got {error:?}"
    );
}

/// The typed `query` gained `search` and `or-groups`: they are mapped onto the
/// same `ListRequest` runner, so `filters AND (g1 OR g2)` is evaluated by the
/// one list implementation and the page stays honest.
#[tokio::test]
#[allow(clippy::large_futures)] // the list runner is deliberately a full store call
async fn typed_list_supports_and_or_search_and_pagination() {
    let host = test_host(memory_pool().await);
    for (name, title, region, status) in [
        ("P-1", "alpha", "east", "open"),
        ("P-2", "beta", "east", "open"),
        ("P-3", "alpha", "west", "closed"),
        ("P-4", "gamma", "west", "open"),
    ] {
        host.docstore_create(
            "Probe",
            &format!(
                r#"{{"name":"{name}","title":"{title}","region":"{region}","status":"{status}"}}"#
            ),
        )
        .await
        .expect("seed row");
    }

    let and_or = ListDocsQuery {
        filters: vec![DocFilter {
            field: "status".into(),
            op: "eq".into(),
            value: "open".into(),
        }],
        or_groups: vec![
            vec![DocFilter {
                field: "title".into(),
                op: "eq".into(),
                value: "alpha".into(),
            }],
            vec![DocFilter {
                field: "region".into(),
                op: "eq".into(),
                value: "west".into(),
            }],
        ],
        ..Default::default()
    };
    let mut rows = host
        .docstore_list("Probe", &and_or)
        .await
        .expect("AND + OR list");
    rows.sort_by(|a, b| a.name.cmp(&b.name));
    assert_eq!(
        rows.iter().map(|row| row.name.as_str()).collect::<Vec<_>>(),
        vec!["P-1", "P-4"],
        "status=open AND (title=alpha OR region=west)"
    );
    assert_eq!(
        host.docstore_count("Probe", &and_or).await.expect("count"),
        2,
        "the count uses the same filters as the list"
    );

    // Inside one OR group the filters are ANDed: east AND alpha is P-1 only,
    // not every east row plus every alpha row.
    let conjunction = ListDocsQuery {
        or_groups: vec![vec![
            DocFilter {
                field: "region".into(),
                op: "eq".into(),
                value: "east".into(),
            },
            DocFilter {
                field: "title".into(),
                op: "eq".into(),
                value: "alpha".into(),
            },
        ]],
        ..Default::default()
    };
    let rows = host
        .docstore_list("Probe", &conjunction)
        .await
        .expect("inner conjunction");
    assert_eq!(rows.len(), 1);
    assert_eq!(rows[0].name, "P-1");

    // Search is the Desk term: case-insensitive over the document.
    let search = ListDocsQuery {
        search: Some("ALPHA".into()),
        ..Default::default()
    };
    let rows = host.docstore_list("Probe", &search).await.expect("search");
    assert_eq!(rows.len(), 2, "both alpha rows, regardless of case");
    assert_eq!(
        host.docstore_count("Probe", &search).await.expect("count"),
        2
    );

    // Pagination is applied to the filtered set, not before it.
    let page = ListDocsQuery {
        filters: vec![DocFilter {
            field: "status".into(),
            op: "eq".into(),
            value: "open".into(),
        }],
        order_by: vec![("name".into(), "asc".into())],
        limit: Some(1),
        offset: Some(1),
        ..Default::default()
    };
    let rows = host.docstore_list("Probe", &page).await.expect("page");
    assert_eq!(rows.len(), 1);
    assert_eq!(rows[0].name, "P-2");
}

/// The advanced typed list cannot express `ne`/`between` through the structural
/// grammar, so the combination is refused with `validation-failed` and points
/// at the complete escape hatch instead of silently dropping the predicate.
#[tokio::test]
async fn typed_list_rejects_serial_ops_with_advanced_fields() {
    let host = test_host(memory_pool().await);
    let query = ListDocsQuery {
        filters: vec![DocFilter {
            field: "title".into(),
            op: "ne".into(),
            value: "drop".into(),
        }],
        search: Some("keep".into()),
        ..Default::default()
    };
    let error = host
        .docstore_list("Probe", &query)
        .await
        .expect_err("ne + search is not representable in ListRequest");
    assert!(
        matches!(
            crate::host::classify_host_error(&error),
            crate::host::HostError::ValidationFailed(_)
        ),
        "expected validation-failed, got {error:?}"
    );
}

/// An empty OR group is a malformed query: it would otherwise mean "match
/// everything" by accident.
#[tokio::test]
async fn typed_list_rejects_an_empty_or_group() {
    let host = test_host(memory_pool().await);
    let query = ListDocsQuery {
        or_groups: vec![Vec::new()],
        ..Default::default()
    };
    let error = host
        .docstore_list("Probe", &query)
        .await
        .expect_err("an empty group is invalid");
    assert!(
        matches!(
            crate::host::classify_host_error(&error),
            crate::host::HostError::ValidationFailed(_)
        ),
        "expected validation-failed, got {error:?}"
    );
}

/// Advanced typed filters run with the caller's permissions, exactly like the
/// JSON list and the typed simple list.
#[tokio::test]
#[allow(clippy::large_futures)]
async fn typed_list_advanced_is_filtered_by_the_caller_permissions() {
    let host = test_host(memory_pool().await);
    host.docstore_create("Probe", r#"{"name":"P-1","title":"secret"}"#)
        .await
        .expect("seed row");

    host.set_current_user(Some(plain_user("stranger@local")));
    let query = ListDocsQuery {
        search: Some("secret".into()),
        ..Default::default()
    };
    let rows = host
        .docstore_list("Probe", &query)
        .await
        .expect("the query itself is allowed");
    assert!(rows.is_empty(), "no DocPerm means no row");
}

/// R-4: `upsert` creates on the first call and updates the same row on a
/// retry, so an ingest replay never forks a second document.
#[tokio::test]
async fn upsert_creates_then_updates_by_name() {
    let host = test_host(memory_pool().await);

    let first = host
        .docstore_upsert("Probe", r#"{"name":"P-1","title":"uno"}"#)
        .await
        .expect("first upsert creates");
    assert_eq!(first.name, "P-1");

    let second = host
        .docstore_upsert("Probe", r#"{"name":"P-1","title":"dos"}"#)
        .await
        .expect("second upsert updates");
    assert_eq!(second.name, "P-1");
    assert!(second.data.contains("dos"), "updated body: {}", second.data);

    // Still one row: the retry updated in place.
    let total = host
        .docstore_count("Probe", &ListDocsQuery::default())
        .await
        .expect("count after upsert");
    assert_eq!(total, 1, "upsert must not fork a second row");
}

/// R-5: `count` agrees with `list` for the host-side (`ne`/`between`)
/// predicates the engine cannot push down, instead of returning the
/// pre-predicate total.
#[tokio::test]
async fn count_applies_host_side_predicates() {
    let host = test_host(memory_pool().await);
    for (name, title) in [("A", "keep"), ("B", "drop"), ("C", "keep")] {
        host.docstore_create(
            "Probe",
            &format!(r#"{{"name":"{name}","title":"{title}"}}"#),
        )
        .await
        .expect("seed row");
    }

    let query = ListDocsQuery {
        filters: vec![DocFilter {
            field: "title".into(),
            op: "ne".into(),
            value: "drop".into(),
        }],
        ..Default::default()
    };
    let total = host.docstore_count("Probe", &query).await.expect("count");
    assert_eq!(total, 2, "`ne` must be applied before counting");

    // The page the same query would return has the same length as the count.
    let rows = host.docstore_list("Probe", &query).await.expect("list");
    assert_eq!(rows.len() as u64, total);
}

/// #20: `aggregate` groups and computes count/sum/avg/max over the matching
/// set; non-numeric values are skipped by the numeric aggregates, and an
/// empty `group-by` yields one grand-total row.
#[tokio::test]
async fn aggregate_groups_and_computes_over_the_match() {
    let host = test_host(memory_pool().await);
    for (name, region, amount) in [
        ("A", "north", "10"),
        ("B", "north", "20"),
        ("C", "south", "5"),
        ("D", "south", "x"), // non-numeric: skipped by sum/avg/max
    ] {
        host.docstore_create(
            "Probe",
            &format!(r#"{{"name":"{name}","region":"{region}","amount":"{amount}"}}"#),
        )
        .await
        .expect("seed row");
    }

    let specs = vec![
        DocAggregateSpec {
            func: "count".into(),
            field: String::new(),
            alias: None,
        },
        DocAggregateSpec {
            func: "sum".into(),
            field: "amount".into(),
            alias: Some("total".into()),
        },
        DocAggregateSpec {
            func: "avg".into(),
            field: "amount".into(),
            alias: None,
        },
        DocAggregateSpec {
            func: "max".into(),
            field: "amount".into(),
            alias: None,
        },
    ];
    let rows = host
        .docstore_aggregate(
            "Probe",
            &ListDocsQuery::default(),
            &["region".into()],
            &specs,
        )
        .await
        .expect("aggregate");

    // One row per region. The *order* is first-seen over the candidate scan,
    // and four rows created inside the same second share `creation`, so their
    // SQL order is not something a test may pin: look each group up instead of
    // indexing the result (the old assertion flaked exactly that way).
    assert_eq!(rows.len(), 2, "one row per region: {rows:?}");
    let by_region = |region: &str| -> &DocAggregateRow {
        rows.iter()
            .find(|row| row.group == vec![("region".to_string(), region.to_string())])
            .unwrap_or_else(|| panic!("no row for region {region}: {rows:?}"))
    };
    assert_eq!(
        by_region("north").values,
        vec![
            ("count".to_string(), "2".to_string()),
            ("total".to_string(), "30".to_string()),
            ("avg_amount".to_string(), "15".to_string()),
            ("max_amount".to_string(), "20".to_string()),
        ]
    );
    assert_eq!(
        by_region("south").values,
        vec![
            ("count".to_string(), "2".to_string()),
            ("total".to_string(), "5".to_string()),
            ("avg_amount".to_string(), "5".to_string()),
            ("max_amount".to_string(), "5".to_string()),
        ],
        "the non-numeric `x` is skipped, leaving one value of 5"
    );

    // Grand total: no `group-by` yields a single row with an empty group.
    let grand = host
        .docstore_aggregate(
            "Probe",
            &ListDocsQuery::default(),
            &[],
            &[DocAggregateSpec {
                func: "count".into(),
                field: String::new(),
                alias: None,
            }],
        )
        .await
        .expect("grand total");
    assert_eq!(grand.len(), 1);
    assert!(grand[0].group.is_empty());
    assert_eq!(
        grand[0].values,
        vec![("count".to_string(), "4".to_string())]
    );
}

/// A verified client certificate is never a global service authorization.
///
/// The boundary resolves it to a role-less `cert:<fingerprint>` principal, so
/// the engine still evaluates the ordinary `DocPerm` policy. A certificate
/// that reaches `ctx` without a bound principal is default-denied; granting a
/// device access is an explicit operator mapping, not an anonymous bypass.
#[tokio::test]
async fn certificate_service_mode_never_opts_into_anonymous_authorization() {
    let host = test_host(memory_pool().await);

    // Default: no user, no service mode → the engine stays default-deny.
    host.set_current_user(None);
    assert!(
        !host.ctx("Equipo").allow_anonymous,
        "without certificate service mode an anonymous context stays default-deny"
    );

    // Certificate marker without a bound principal: still default-deny.
    host.set_certificate_service(true);
    let cert_only = host.ctx("Equipo");
    assert!(
        !cert_only.allow_anonymous,
        "a certificate alone must not enable the anonymous service bypass"
    );
    assert!(
        cert_only.user.is_none(),
        "the boundary must bind a principal; ctx must not fabricate one"
    );

    // A real user is never downgraded to anonymous service mode.
    host.set_current_user(Some(admin()));
    let with_user = host.ctx("Equipo");
    assert!(
        with_user.user.is_some(),
        "a bound user is preserved under certificate service mode"
    );
    assert!(
        !with_user.allow_anonymous,
        "a bound caller keeps normal role checks, never the anonymous bypass"
    );

    // Leaving the mode restores default-deny for the next operation.
    host.set_current_user(None);
    host.set_certificate_service(false);
    assert!(
        !host.ctx("Equipo").allow_anonymous,
        "service mode does not leak across operations"
    );
}

/// `platform.can` and `data.get` answer the same question for the same
/// principal: administrator allowed, plain user denied, anonymous denied (the
/// engine default-denies a missing user; `Guest` is a user, not "no user").
#[tokio::test]
async fn session_can_matches_docstore_get_for_the_same_principal() {
    let host = test_host(memory_pool().await);
    let created = host
        .docstore_create("Probe", r#"{"title":"shared"}"#)
        .await
        .expect("create as admin");

    assert!(
        host.session_can("Probe", "read", Some(&created.name))
            .await
            .expect("admin verdict")
    );
    host.docstore_get("Probe", &created.name)
        .await
        .expect("admin get");

    host.set_current_user(Some(plain_user("nobody@x")));
    assert!(
        !host
            .session_can("Probe", "read", Some(&created.name))
            .await
            .expect("plain verdict")
    );
    assert!(
        host.docstore_get("Probe", &created.name).await.is_err(),
        "the plain user's get must be denied too"
    );

    host.set_current_user(None);
    assert!(
        !host
            .session_can("Probe", "read", Some(&created.name))
            .await
            .expect("anonymous verdict")
    );
    assert!(
        host.docstore_get("Probe", &created.name).await.is_err(),
        "an anonymous get is default-denied, so can must be false"
    );
}

/// H7/M: a row-level `session::can` check answers `false` for a row that
/// does not exist, exactly like a row the caller may not see. The guest
/// never learns whether an arbitrary id exists.
#[tokio::test]
async fn session_can_does_not_reveal_whether_a_row_exists() {
    let host = test_host(memory_pool().await);
    let created = host
        .docstore_create("Probe", r#"{"title":"present"}"#)
        .await
        .expect("create as admin");
    host.set_current_user(Some(plain_user("nobody@x")));

    let missing = host
        .session_can("Probe", "read", Some("DOES-NOT-EXIST"))
        .await
        .expect("a missing row is a verdict, not an error");
    let existing = host
        .session_can("Probe", "read", Some(&created.name))
        .await
        .expect("an unreadable row is a verdict");
    assert!(!missing, "a missing row must not be readable");
    assert!(
        !existing,
        "the plain user must be denied on the admin-owned row"
    );
    assert_eq!(
        missing, existing,
        "the two cases must be indistinguishable to the guest"
    );
}

/// C5: `platform.can(read, name)` must agree with `get`/`list` when a `User
/// Permission` narrows the row through a `Link` to another DocType.
#[tokio::test]
async fn session_can_applies_link_scoped_user_permissions() {
    use ferris_core::permissions::{
        Permission, PermissionEngine, Policy, PolicyStatement, Principal, Resource,
        UserPermissionRule, UserPermissionRules, UserPermissionSource, set_global_engine,
        set_user_permission_source,
    };
    use ferris_schema::{DoctypeMeta, FieldMeta};
    use std::sync::Arc;

    let _guard = crate::test_scope::lock();

    struct Rules(Vec<UserPermissionRule>);
    impl UserPermissionSource for Rules {
        fn rules_for(&self, user: &str) -> UserPermissionRules {
            UserPermissionRules::from(
                self.0
                    .iter()
                    .filter(|rule| rule.user == user)
                    .cloned()
                    .collect::<Vec<_>>(),
            )
        }
    }

    ferris_schema::register_doctype(DoctypeMeta {
        name: "UPCustomer".into(),
        fields: vec![FieldMeta::data("title")],
        ..Default::default()
    });
    ferris_schema::register_doctype(DoctypeMeta {
        name: "UPOrder".into(),
        fields: vec![FieldMeta::link("customer", "UPCustomer")],
        ..Default::default()
    });

    let previous = ferris_core::permissions::global_engine_ref()
        .read()
        .unwrap_or_else(std::sync::PoisonError::into_inner)
        .clone();
    let mut engine = PermissionEngine::default();
    engine.add_policy(Policy::new(vec![PolicyStatement::allow(
        vec![Principal::role("Sales")],
        vec![Permission::Read],
        vec![Resource::new("UPOrder", "*")],
    )]));
    set_global_engine(engine);
    set_user_permission_source(Arc::new(Rules(vec![
        UserPermissionRule::new("sales@local", "UPCustomer", "CUST-A")
            .with_applicable_for("UPOrder"),
    ])));

    let host = test_host(memory_pool().await);
    host.docstore_create("UPOrder", r#"{"name":"SO-A","customer":"CUST-A"}"#)
        .await
        .expect("allowed order seeds");
    host.docstore_create("UPOrder", r#"{"name":"SO-B","customer":"CUST-B"}"#)
        .await
        .expect("blocked order seeds");

    let mut sales = plain_user("sales@local");
    sales.roles = vec!["Sales".to_string()];
    host.set_current_user(Some(sales));
    let allowed = host
        .session_can("UPOrder", "read", Some("SO-A"))
        .await
        .expect("an allowed row is a verdict");
    let denied = host
        .session_can("UPOrder", "read", Some("SO-B"))
        .await
        .expect("a narrowed row is a verdict");
    assert!(allowed, "the row links CUST-A, which the user may reach");
    assert!(!denied, "the row links CUST-B, outside the rule");

    ferris_core::permissions::clear_user_permission_source();
    set_global_engine(previous);
}

/// A Permission Type (`approve`, `download`, …) is resolved through the same
/// effective `Custom DocPerm` rules as the Desk. An unknown-to-the-built-ins
/// action is a verdict, never the "unknown permission" error the old parser
/// returned.
#[tokio::test]
async fn a_custom_permission_name_is_a_verdict_not_an_error() {
    let host = test_host(memory_pool().await);
    host.set_current_user(Some(plain_user("nobody@x")));

    let verdict = host
        .session_can("Probe", "approve", None)
        .await
        .expect("a custom permission type is a valid question");
    assert!(!verdict, "no Custom DocPerm rule grants it");
}

/// `select` is a real action on the `platform.can` surface: it parses through
/// the same `Permission` enum as read/write, so a rule that carries it answers
/// true and a read-only rule answers false.
#[tokio::test]
async fn session_can_answers_the_select_right() {
    use ferris_core::permissions::{
        Permission, PermissionEngine, Policy, PolicyStatement, Principal, Resource,
        set_global_engine,
    };

    let _guard = crate::test_scope::lock();
    const WITH_SELECT: &str = "B2 SelectCan With";
    const READ_ONLY: &str = "B2 SelectCan ReadOnly";

    let previous = ferris_core::permissions::global_engine_ref()
        .read()
        .unwrap_or_else(std::sync::PoisonError::into_inner)
        .clone();
    let mut engine = PermissionEngine::default();
    engine.add_policy(Policy::new(vec![
        PolicyStatement::allow(
            vec![Principal::role("Lister")],
            vec![Permission::Select],
            vec![Resource::new(WITH_SELECT, "*")],
        ),
        PolicyStatement::allow(
            vec![Principal::role("Lister")],
            vec![Permission::Read],
            vec![Resource::new(READ_ONLY, "*")],
        ),
    ]));
    set_global_engine(engine);

    let host = test_host(memory_pool().await);
    let mut lister = plain_user("lister@x");
    lister.roles = vec!["Lister".to_string()];
    host.set_current_user(Some(lister));

    assert!(
        host.session_can(WITH_SELECT, "select", None)
            .await
            .expect("a select question is a verdict"),
        "a rule with `select` must grant it"
    );
    assert!(
        !host
            .session_can(READ_ONLY, "select", None)
            .await
            .expect("a select question is a verdict"),
        "a read-only rule must not grant Select"
    );

    set_global_engine(previous);
}

/// B7: `write-disposition.silent` is honoured by **create** and **update**, not
/// only by `upsert`. The host must still persist and stamp the row; what it
/// suppresses is the plugin `doctype-event` forwarder, which is observable
/// through `HookContext::suppress_events` inside any global hook.
#[tokio::test]
async fn silent_create_and_update_mark_the_engine_context() {
    use std::sync::Arc;
    use std::sync::Mutex as StdMutex;

    const DOCTYPE: &str = "B7SilentProbe";
    ferris_schema::register_doctype(ferris_schema::DoctypeMeta {
        name: DOCTYPE.to_string(),
        fields: vec![ferris_schema::FieldMeta::data("title")],
        ..Default::default()
    });

    let seen: Arc<StdMutex<Vec<bool>>> = Arc::new(StdMutex::new(Vec::new()));
    for point in [HookPoint::BeforeInsert, HookPoint::BeforeSave] {
        let seen = Arc::clone(&seen);
        HookRegistry::replace_global(
            &format!("b7-silent-{}", point.as_str()),
            DOCTYPE.to_string(),
            point,
            Box::new(move |ctx: &mut HookContext, _doc: &mut dyn DocumentHook| {
                let seen = Arc::clone(&seen);
                let suppressed = ctx.suppress_events();
                Box::pin(async move {
                    seen.lock().unwrap().push(suppressed);
                    Ok(())
                })
            }),
            0,
            None,
        );
    }

    let host = test_host(memory_pool().await);
    let quiet = host
        .docstore_create_no_events(DOCTYPE, r#"{"name":"Q-1","title":"quiet"}"#)
        .await
        .expect("a silent create still persists");
    assert_eq!(quiet.name, "Q-1");
    let loud = host
        .docstore_create(DOCTYPE, r#"{"name":"L-1","title":"loud"}"#)
        .await
        .expect("a normal create persists");
    assert_eq!(loud.name, "L-1");

    host.docstore_update_no_events(DOCTYPE, "Q-1", r#"{"title":"quiet-2"}"#)
        .await
        .expect("a silent update still persists");
    host.docstore_update(DOCTYPE, "L-1", r#"{"title":"loud-2"}"#)
        .await
        .expect("a normal update persists");

    assert_eq!(
        *seen.lock().unwrap(),
        [true, false, true, false],
        "create and update must pass `suppress_events` when disposition is silent"
    );
    // The writes themselves happened: suppression is not a skipped write.
    let stored = host.docstore_get(DOCTYPE, "Q-1").await.expect("row exists");
    assert!(stored.data.contains("quiet-2"), "{}", stored.data);
}

/// B7: a `data.data.apply` delete is no longer silent. The engine runs both
/// post-delete points after the batch commits; the host path reaches them with
/// the op's own context.
#[tokio::test]
async fn apply_ops_delete_emits_the_post_delete_hooks() {
    use std::sync::Arc;
    use std::sync::Mutex as StdMutex;

    const DOCTYPE: &str = "B7BatchDeleteProbe";
    ferris_schema::register_doctype(ferris_schema::DoctypeMeta {
        name: DOCTYPE.to_string(),
        fields: vec![ferris_schema::FieldMeta::data("title")],
        ..Default::default()
    });

    let log: Arc<StdMutex<Vec<String>>> = Arc::new(StdMutex::new(Vec::new()));
    for point in [HookPoint::OnTrash, HookPoint::AfterDelete] {
        let log = Arc::clone(&log);
        let event = point.as_str().to_string();
        HookRegistry::replace_global(
            &format!("b7-apply-delete-{event}"),
            DOCTYPE.to_string(),
            point,
            Box::new(move |_ctx: &mut HookContext, _doc: &mut dyn DocumentHook| {
                let log = Arc::clone(&log);
                let event = event.clone();
                Box::pin(async move {
                    log.lock().unwrap().push(event);
                    Ok(())
                })
            }),
            0,
            None,
        );
    }

    let host = test_host(memory_pool().await);
    let created = host
        .docstore_create(DOCTYPE, r#"{"name":"D-1","title":"delete me"}"#)
        .await
        .expect("seed row");

    host.docstore_apply(&[DocOp {
        kind: "delete".into(),
        doctype: DOCTYPE.into(),
        name: created.name.clone(),
        data: None,
        expected_version: None,
        disposition: WriteDisposition::EmitEvents,
        reference: None,
    }])
    .await
    .expect("the batch delete commits");

    assert_eq!(
        *log.lock().unwrap(),
        ["on_trash".to_string(), "after_delete".to_string()],
        "a batched delete must emit OnTrash and AfterDelete"
    );
}

/// P1-1: the host copies the `DocType`'s naming declaration into the engine
/// context. Every host write path shares `doc_context`, so `create`,
/// `create_bulk` and a batched `apply` must all name the row after `code` —
/// before the fix they minted a UUID and ignored `naming_field`.
#[tokio::test]
async fn field_naming_from_metadata_names_every_host_write() {
    let host = test_host(memory_pool().await);

    let created = host
        .docstore_create("NamingProbe", r#"{"code":"NP-CREATE","title":"one"}"#)
        .await
        .expect("create names from the field");
    assert_eq!(created.name, "NP-CREATE");

    let bulk = host
        .docstore_bulk_create(
            "NamingProbe",
            &[
                r#"{"code":"NP-BULK-1","title":"two"}"#.to_string(),
                r#"{"code":"NP-BULK-2","title":"three"}"#.to_string(),
            ],
        )
        .await
        .expect("create_bulk names from the field");
    assert_eq!(
        bulk.iter()
            .map(|record| record.name.as_str())
            .collect::<Vec<_>>(),
        ["NP-BULK-1", "NP-BULK-2"]
    );

    let applied = host
        .docstore_apply(&[DocOp {
            kind: "create".into(),
            doctype: "NamingProbe".into(),
            name: String::new(),
            data: Some(r#"{"code":"NP-APPLY","title":"four"}"#.into()),
            expected_version: None,
            disposition: WriteDisposition::EmitEvents,
            reference: None,
        }])
        .await
        .expect("apply names from the field");
    assert_eq!(applied.len(), 1);
    assert_eq!(applied[0].name, "NP-APPLY");
}

/// P1-1 (series): the host context must copy the declared `naming_series` as
/// well as the type. Without it, an implicit `Series` had an empty pattern and
/// the engine fell back to a UUID.
#[tokio::test]
async fn series_naming_from_metadata_names_a_host_create() {
    let host = test_host(memory_pool().await);
    let created = host
        .docstore_create("NamingSeriesProbe", r#"{"title":"one"}"#)
        .await
        .expect("create names from the declared series");
    assert_eq!(created.name, "NS-00001");
}

/// P0-2: boxing the engine future keeps the host's `data.apply` state machine
/// off the worker stack. Before the boxing, the whole engine write path was
/// embedded in this future; the bound is deliberately generous (16 KiB) so it
/// catches the regression that matters — the engine future reappearing inline —
/// without pinning an exact layout.
#[tokio::test]
async fn the_apply_future_stays_small_with_the_engine_boxed() {
    let host = test_host(memory_pool().await);
    let ops = vec![DocOp {
        kind: "create".into(),
        doctype: "Probe".into(),
        name: String::new(),
        data: Some(r#"{"title":"size"}"#.into()),
        expected_version: None,
        disposition: WriteDisposition::EmitEvents,
        reference: None,
    }];
    let future = host.docstore_apply_scoped(&ops, None);
    let size = std::mem::size_of_val(&future);
    drop(future);
    assert!(
        size < 16 * 1024,
        "the host apply future is {size} bytes; the engine call must stay boxed"
    );
}
