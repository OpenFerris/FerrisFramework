//! Probe guest for the Virtual DocType and Virtual DocField bridges (audit
//! A9/A10).
//!
//! The app declares one `is_virtual` `DocType` (`ProbeVirtual`) through
//! `schema::declare-doctype` and answers its operations on the reserved
//! `virtual-call` route of `handle-request`. The rows live in the instance's own
//! memory, so a host test can prove the whole path: a request for the virtual
//! DocType crosses to the guest, the guest answers, and the host never touches a
//! `tab…` table.
//!
//! It also declares three stored `DocType`s with one `virtual` field each, and
//! answers them on the reserved `virtual-field` route:
//!
//! * `ProbeField.upper` uppercases `title` (a successful computation);
//! * `ProbeFieldFails.explode` answers `500` (a failing provider);
//! * `ProbeFieldMissing.unhandled` answers `404` (no provider for the field).
//!
//! Semantics the host relies on:
//! * `list` honours `limit`/`offset` and returns the page;
//! * `count` returns the **total**, ignoring `limit`/`offset`;
//! * `create` names the document itself; every write answer carries `name`;
//! * `name == "boom"` (a `get`) answers a typed `validation-failed` so the host
//!   test can prove the guest's error kind survives;
//! * an unknown op answers `404` with a message, exercising the status mapping;
//! * a `virtual-field` answer is the field's raw JSON value, not a document.

use std::sync::Mutex;

use serde_json::{Value, json};
use wit_bindgen::generate;

generate!({
    world: "ferris-app",
    path: "../../../wit/ferris.wit",
});

const DOCTYPE: &str = "ProbeVirtual";

/// The declared metadata: two plain fields and `is_virtual`.
const DEFINITION: &str = r#"{
    "name": "ProbeVirtual",
    "module": "probe",
    "is_virtual": true,
    "fields": [
        {"fieldname": "title", "fieldtype": "Data", "label": "Title"},
        {"fieldname": "idx", "fieldtype": "Int", "label": "Index"}
    ]
}"#;

/// A stored DocType whose `upper` field is computed on read by the guest.
const FIELD_DEFINITION: &str = r#"{
    "name": "ProbeField",
    "module": "probe",
    "fields": [
        {"fieldname": "title", "fieldtype": "Data", "label": "Title"},
        {"fieldname": "upper", "fieldtype": "Data", "label": "Upper", "virtual": true}
    ]
}"#;

/// A stored DocType whose virtual field provider answers `500`.
const FIELD_FAILS_DEFINITION: &str = r#"{
    "name": "ProbeFieldFails",
    "module": "probe",
    "fields": [
        {"fieldname": "title", "fieldtype": "Data", "label": "Title"},
        {"fieldname": "explode", "fieldtype": "Data", "label": "Explode", "virtual": true}
    ]
}"#;

/// A stored DocType whose virtual field the guest does not serve (`404`).
const FIELD_MISSING_DEFINITION: &str = r#"{
    "name": "ProbeFieldMissing",
    "module": "probe",
    "fields": [
        {"fieldname": "title", "fieldtype": "Data", "label": "Title"},
        {"fieldname": "unhandled", "fieldtype": "Data", "label": "Unhandled", "virtual": true}
    ]
}"#;

/// A stored DocType with a `Password` and a virtual field that reports whatever
/// the provider received: the host test asserts the secret arrives masked.
const FIELD_REDACTED_DEFINITION: &str = r#"{
    "name": "ProbeFieldRedacted",
    "module": "probe",
    "fields": [
        {"fieldname": "title", "fieldtype": "Data", "label": "Title"},
        {"fieldname": "api_secret", "fieldtype": "Password", "label": "API Secret"},
        {"fieldname": "leak", "fieldtype": "Data", "label": "Leak", "virtual": true}
    ]
}"#;

/// Ten seeded documents, `v-0` … `v-9`. The instance is the data source, so the
/// state survives between calls (a host test mutates it through the engine).
static ROWS: Mutex<Vec<Value>> = Mutex::new(Vec::new());
static NEXT: Mutex<u64> = Mutex::new(0);

fn seed() -> Vec<Value> {
    (0..10)
        .map(|i| {
            json!({
                "name": format!("v-{i}"),
                "title": format!("Row {i}"),
                "idx": i,
            })
        })
        .collect()
}

/// The current rows, seeded on first use.
fn rows() -> std::sync::MutexGuard<'static, Vec<Value>> {
    let mut rows = ROWS
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner);
    if rows.is_empty() {
        *rows = seed();
    }
    rows
}

fn ok(body: String) -> Result<Response, Error> {
    Ok(Response {
        status: 200,
        headers: vec![("content-type".to_string(), "application/json".to_string())],
        body: body.into_bytes(),
    })
}

fn status(code: u16, message: &str) -> Result<Response, Error> {
    Ok(Response {
        status: code,
        headers: vec![("content-type".to_string(), "text/plain".to_string())],
        body: message.as_bytes().to_vec(),
    })
}

/// One virtual operation, dispatched from the JSON envelope.
fn virtual_call(envelope: &Value) -> Result<Response, Error> {
    let op = envelope
        .get("op")
        .and_then(Value::as_str)
        .unwrap_or_default();
    let name = envelope.get("name").and_then(Value::as_str);
    let payload = envelope.get("payload").cloned().unwrap_or(Value::Null);

    match op {
        "list" => {
            let limit = payload.get("limit").and_then(Value::as_u64).unwrap_or(20) as usize;
            let offset = payload.get("offset").and_then(Value::as_u64).unwrap_or(0) as usize;
            let rows = rows();
            let page: Vec<&Value> = rows.iter().skip(offset).take(limit).collect();
            ok(serde_json::to_string(&page).unwrap_or_else(|_| "[]".to_string()))
        }
        "count" => ok(rows().len().to_string()),
        "get" => {
            let Some(name) = name else {
                return status(422, "`get` needs a document name");
            };
            if name == "boom" {
                return Err(Error::ValidationFailed(
                    "the guest refuses `boom`".to_string(),
                ));
            }
            match rows().iter().find(|row| row["name"] == name) {
                Some(row) => ok(serde_json::to_string(row).unwrap_or_else(|_| "null".to_string())),
                None => status(404, &format!("no document `{name}`")),
            }
        }
        "create" => {
            let mut document = payload;
            let mut next = NEXT
                .lock()
                .unwrap_or_else(std::sync::PoisonError::into_inner);
            *next += 1;
            document["name"] = json!(format!("v-new-{next}"));
            rows().push(document.clone());
            drop(next);
            ok(serde_json::to_string(&document).unwrap_or_else(|_| "null".to_string()))
        }
        "update" => {
            let Some(name) = name else {
                return status(422, "`update` needs a document name");
            };
            let mut rows = rows();
            let Some(index) = rows.iter().position(|row| row["name"] == name) else {
                return status(404, &format!("no document `{name}`"));
            };
            let mut document = payload;
            document["name"] = json!(name);
            rows[index] = document.clone();
            ok(serde_json::to_string(&document).unwrap_or_else(|_| "null".to_string()))
        }
        "delete" => {
            let Some(name) = name else {
                return status(422, "`delete` needs a document name");
            };
            let mut rows = rows();
            let Some(index) = rows.iter().position(|row| row["name"] == name) else {
                return status(404, &format!("no document `{name}`"));
            };
            rows.remove(index);
            ok("null".to_string())
        }
        other => status(404, &format!("unknown virtual op `{other}`")),
    }
}

/// One Virtual DocField computation, dispatched from the JSON envelope.
///
/// The `doc` is the host's already redacted projection. The answer is the
/// field's JSON value, not a document.
fn virtual_field(envelope: &Value) -> Result<Response, Error> {
    let doctype = envelope
        .get("doctype")
        .and_then(Value::as_str)
        .unwrap_or_default();
    let field = envelope
        .get("field")
        .and_then(Value::as_str)
        .unwrap_or_default();
    let document = envelope.get("doc").cloned().unwrap_or(Value::Null);

    match (doctype, field) {
        ("ProbeField", "upper") => {
            let title = document
                .get("title")
                .and_then(Value::as_str)
                .unwrap_or_default();
            ok(json!(title.to_uppercase()).to_string())
        }
        ("ProbeFieldFails", "explode") => status(500, "the guest failed the field"),
        // The field is declared `virtual`, but this app serves no provider for
        // it: the host maps the status to the typed missing-provider error.
        ("ProbeFieldMissing", "unhandled") => status(404, "no provider for this field"),
        // Echo what the provider received, so the host test can prove the
        // `Password` reached the guest already masked.
        ("ProbeFieldRedacted", "leak") => ok(json!({
            "secret": document.get("api_secret").cloned().unwrap_or(Value::Null),
        })
        .to_string()),
        (doctype, field) => status(404, &format!("no virtual field `{doctype}.{field}`")),
    }
}

struct Probe;

impl Guest for Probe {
    fn describe() -> Result<ferris::framework::descriptor::Descriptor, Error> {
        // The descriptor subset has no `is-virtual` flag, so the DocType takes
        // the `declare-doctype` escape hatch. It runs inside `describe()` and the
        // host registers it (and this app as its provider) before serving.
        ferris::framework::schema::declare_doctype(DEFINITION)?;
        ferris::framework::schema::declare_doctype(FIELD_DEFINITION)?;
        ferris::framework::schema::declare_doctype(FIELD_FAILS_DEFINITION)?;
        ferris::framework::schema::declare_doctype(FIELD_MISSING_DEFINITION)?;
        ferris::framework::schema::declare_doctype(FIELD_REDACTED_DEFINITION)?;
        Ok(ferris::framework::descriptor::Descriptor {
            locales: None,
            capabilities: vec![
                ferris::framework::types::Capability::Schema,
                // The reserved virtual-call route rides on `handle-request`;
                // declaring `routes` is what makes that export dispatchable.
                ferris::framework::types::Capability::Routes,
            ],
            routes: vec![ferris::framework::descriptor::Route {
                id: "virtual".to_string(),
                method: "POST".to_string(),
                path: "/virtual".to_string(),
                kind: ferris::framework::descriptor::RouteKind::Http,
                auth: None,
                body_limit: None,
                tls_server: None,
                listener: None,
            }],
            auth_mode: ferris::framework::types::RouteAuth::None,
            http_policy: None,
            tls_client: None,
            tls_server: None,
            doctypes: Vec::new(),
            themes: Vec::new(),
            folders: Vec::new(),
            workspaces: Vec::new(),
            methods: Vec::new(),
            ui_extensions: None,
            dashboards: None,
            widgets: None,
            website: None,
            assets: None,
            subscriptions: None,
            config: None,
            plugin_version: None,
            requires: None,
            requires_apps: None,
        })
    }

    fn handle_request(route_id: String, req: HttpRequest) -> Result<Response, Error> {
        // The host's reserved provider route.
        if route_id == "virtual-call" {
            let envelope: Value = serde_json::from_slice(&req.body)
                .map_err(|error| Error::ValidationFailed(format!("bad envelope: {error}")))?;
            if envelope.get("doctype").and_then(Value::as_str) != Some(DOCTYPE) {
                return status(404, "not this app's virtual DocType");
            }
            return virtual_call(&envelope);
        }
        if route_id == "virtual-field" {
            let envelope: Value = serde_json::from_slice(&req.body)
                .map_err(|error| Error::ValidationFailed(format!("bad envelope: {error}")))?;
            return virtual_field(&envelope);
        }
        status(404, &format!("unknown route `{route_id}`"))
    }

    fn doctype_event(
        _event: String,
        _doctype: String,
        _name: String,
        _data: String,
    ) -> Result<(), Error> {
        Ok(())
    }

    fn handle_stream(_stream_id: String, chunk: Vec<u8>) -> Result<Vec<u8>, Error> {
        Ok(chunk)
    }

    fn handle_stream_event(_stream_id: String, _event: StreamEvent) -> Result<(), Error> {
        Ok(())
    }

    fn handle_datagram(_stream_id: String, data: Vec<u8>, _peer: String) -> Result<Vec<u8>, Error> {
        Ok(data)
    }

    fn handle_job(_job_type: String, payload: String) -> Result<String, Error> {
        Ok(payload)
    }

    fn ui_asset(_path: String) -> Result<Vec<u8>, Error> {
        Err(Error::NotFound("no assets".to_string()))
    }

    fn ui_widget(_widget: String, _params: Vec<(String, String)>) -> Result<String, Error> {
        Err(Error::NotFound("no widget".to_string()))
    }
}

export!(Probe);
