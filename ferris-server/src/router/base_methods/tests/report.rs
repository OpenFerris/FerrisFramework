//! `report.list` / `report.run`: the 200/403/404 paths through the shared
//! report engine, including the `Report.allowed_roles` gate.

use super::*;
use ferris_document::{DocumentEngine, EngineContext};

/// A caller with exactly the given roles (no superuser shortcut).
fn role_user(id: &str, roles: &[&str]) -> User {
    let mut user = outsider(id);
    user.roles = roles.iter().map(|role| (*role).to_string()).collect();
    user
}

/// Store a saved Query Report over the probe `DocType`.
async fn create_report(api: &ApiState, allowed_roles: serde_json::Value) -> String {
    let meta = ferris_api::store::effective_meta(&api.pool, "Report")
        .await
        .expect("Report meta")
        .expect("Report is registered");
    let mut ctx = EngineContext::new("Report".to_string(), "");
    ctx.meta = Some(&meta);
    ctx.user = Some(admin());
    let doc = DocumentEngine::new(api.pool.clone())
        .create(
            &ctx,
            Value::from_json(json!({
                "report_name": "Probe Report",
                "ref_doctype": PROBE,
                "report_type": "Query Report",
                "query": "SELECT name, title FROM tabBaseMethodProbe ORDER BY name",
                "allowed_roles": allowed_roles,
            })),
        )
        .await
        .expect("Report row");
    doc.get("name")
        .and_then(Value::as_str)
        .unwrap_or_default()
        .to_string()
}

/// Grant `Report` on the probe `DocType` to the `Sales` role, as a `DocPerm`
/// row would.
fn allow_sales_to_report() {
    use ferris_core::permissions::{Permission, Policy, PolicyStatement, Principal, Resource};

    let mut engine = PermissionEngine::default();
    engine.add_policy(Policy::new(vec![PolicyStatement::allow(
        vec![Principal::role("Sales")],
        vec![Permission::Report],
        vec![Resource::new("doctype", PROBE), Resource::new(PROBE, "*")],
    )]));
    set_global_engine(engine);
}

fn listed_names(listed: &Value) -> Vec<String> {
    listed
        .as_array()
        .expect("report.list answers an array")
        .iter()
        .filter_map(|report| report.get("name").and_then(Value::as_str))
        .map(str::to_string)
        .collect()
}

#[tokio::test]
async fn report_list_and_run_answer_200_and_never_publish_the_sql() {
    let (api, _guard) = isolated().await;
    let methods = registry(&api);
    std::boxed::Box::pin(create_probe(&api)).await;
    let name = create_report(&api, json!(["All"])).await;

    let listed = as_user(&methods, REPORT_LIST_METHOD, json!({}), Some(admin()))
        .await
        .expect("reports list");
    let entries = listed.as_array().expect("an array of definitions");
    let report = entries
        .iter()
        .find(|report| report.get("name").and_then(Value::as_str) == Some(name.as_str()))
        .expect("the saved report is listed");
    assert_eq!(
        report.get("ref_doctype").and_then(Value::as_str),
        Some(PROBE)
    );
    assert!(report.get("filters").is_some(), "{report:?}");
    assert!(report.get("query").is_none(), "SQL leaked: {report:?}");
    assert!(report.get("script").is_none(), "script leaked: {report:?}");

    // `doctype` narrows the same permission-filtered list.
    let narrowed = as_user(
        &methods,
        REPORT_LIST_METHOD,
        json!({ "doctype": PROBE }),
        Some(admin()),
    )
    .await
    .expect("reports list by doctype");
    assert!(listed_names(&narrowed).contains(&name));

    let empty = as_user(
        &methods,
        REPORT_LIST_METHOD,
        json!({ "doctype": "Some Other DocType" }),
        Some(admin()),
    )
    .await
    .expect("reports list for another doctype");
    assert!(listed_names(&empty).is_empty(), "{empty:?}");

    let result = as_user(
        &methods,
        REPORT_RUN_METHOD,
        json!({ "name": name }),
        Some(admin()),
    )
    .await
    .expect("report runs");
    let columns: Vec<&str> = result
        .get("columns")
        .and_then(Value::as_array)
        .expect("columns")
        .iter()
        .filter_map(|column| column.get("fieldname").and_then(Value::as_str))
        .collect();
    assert_eq!(columns, vec!["name", "title"]);
    let rows = result.get("rows").and_then(Value::as_array).expect("rows");
    assert_eq!(rows.len(), 1, "{result:?}");
    assert_eq!(rows[0].as_array().map(Vec::len), Some(2));
    let rendered = result.to_json().to_string();
    assert!(rendered.contains("BASE-1"), "{rendered}");
    assert!(rendered.contains("Findable"), "{rendered}");
    assert!(!rendered.contains("SELECT"), "SQL leaked: {rendered}");

    // A missing saved report is 404, not an empty result.
    let missing = as_user(
        &methods,
        REPORT_RUN_METHOD,
        json!({ "name": "NO-SUCH-REPORT" }),
        Some(admin()),
    )
    .await
    .expect_err("a missing report is not found");
    assert_eq!(status(missing), 404);

    // No ambient user: the method cannot decide whose reports to list.
    let denied = as_user(&methods, REPORT_LIST_METHOD, json!({}), None)
        .await
        .expect_err("anonymous callers are refused");
    assert_eq!(status(denied), 403);
    let denied = as_user(&methods, REPORT_RUN_METHOD, json!({ "name": name }), None)
        .await
        .expect_err("anonymous callers are refused");
    assert_eq!(status(denied), 403);
}

#[tokio::test]
async fn report_allowed_roles_gate_the_list_and_the_run() {
    let (api, _guard) = isolated().await;
    let methods = registry(&api);
    std::boxed::Box::pin(create_probe(&api)).await;
    allow_sales_to_report();

    let sales_only = create_report(&api, json!(["Sales"])).await;
    let open = create_report(&api, json!(["All"])).await;
    let sales = role_user("sales", &["Sales"]);
    let support = role_user("support", &["Support"]);

    // A report naming `Sales` is invisible to `Support`, but `All` is not.
    let listed = as_user(
        &methods,
        REPORT_LIST_METHOD,
        json!({}),
        Some(support.clone()),
    )
    .await
    .expect("reports list for Support");
    let names = listed_names(&listed);
    assert!(!names.contains(&sales_only), "{names:?}");
    assert!(names.contains(&open), "{names:?}");

    let listed = as_user(&methods, REPORT_LIST_METHOD, json!({}), Some(sales.clone()))
        .await
        .expect("reports list for Sales");
    let names = listed_names(&listed);
    assert!(names.contains(&sales_only), "{names:?}");
    assert!(names.contains(&open), "{names:?}");

    // Sales holds `Report` on the source DocType and is named: 200.
    as_user(
        &methods,
        REPORT_RUN_METHOD,
        json!({ "name": sales_only }),
        Some(sales),
    )
    .await
    .expect("Sales may run the report it is named in");

    // Support is not named by the report: 403 before the doc-type check.
    let denied = as_user(
        &methods,
        REPORT_RUN_METHOD,
        json!({ "name": sales_only }),
        Some(support.clone()),
    )
    .await
    .expect_err("a role outside allowed_roles is forbidden");
    assert_eq!(status(denied), 403);

    // `All` admits Support through `allowed_roles`, but the caller still needs
    // `Report` on the declared `ref_doctype`: 403 from the same guard the HTTP
    // route applies.
    let denied = as_user(
        &methods,
        REPORT_RUN_METHOD,
        json!({ "name": open }),
        Some(support),
    )
    .await
    .expect_err("Report on the source DocType is still required");
    assert_eq!(status(denied), 403);

    // A superuser bypasses both gates, as on the HTTP route.
    as_user(
        &methods,
        REPORT_RUN_METHOD,
        json!({ "name": sales_only }),
        Some(admin()),
    )
    .await
    .expect("System Manager sees every report");
}
