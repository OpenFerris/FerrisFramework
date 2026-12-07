//! Host-side dispatcher for the worker's `HostApi` RPCs.
//!
//! The host is the only process with the database and the network. Each RPC
//! carries the ambient user of the guest call; the dispatcher binds it on the
//! `RealHostApi` before invoking the method, so authorization is the same one
//! an in-process app would get.

use std::sync::Arc;

use anyhow::Result;
use ferris_wasm::{
    CertUsage, DocAggregateSpec, DocOp, HostApi, ListDocsQuery, OutboundHttpRequest, ProcessSpec,
    UserContext,
};
use serde::Deserialize;
use serde_json::{Value, json};
use tokio::net::UnixStream;

use crate::protocol::{RpcReply, RpcRequest, read_frame, write_frame};

/// Serve every RPC of one worker until the socket closes.
///
/// # Errors
///
/// The socket fails; a per-call error is returned to the worker, not to this
/// function.
pub async fn serve(mut stream: UnixStream, api: Arc<dyn HostApi>) -> Result<()> {
    loop {
        let request: RpcRequest = match read_frame(&mut stream).await {
            Ok(request) => request,
            Err(_) => break,
        };
        bind_user(api.as_ref(), request.user);
        let reply = match dispatch(api.as_ref(), &request.method, request.params).await {
            Ok(value) => RpcReply::Ok(value),
            Err(error) => RpcReply::Err(format!("{error:#}")),
        };
        api.set_current_user(None);
        write_frame(&mut stream, &reply).await?;
    }
    Ok(())
}

fn bind_user(api: &dyn HostApi, user: Option<UserContext>) {
    let user = user.map(|context| {
        let mut user = ferris_auth::User::system_user(context.name, context.email);
        user.roles = context.roles;
        user
    });
    api.set_current_user(user);
}

#[allow(clippy::too_many_lines)]
async fn dispatch(api: &dyn HostApi, method: &str, params: Value) -> Result<Value> {
    match method {
        "docstore_list" => {
            #[derive(Deserialize)]
            struct Args {
                doctype: String,
                query: ListDocsQuery,
            }
            let args: Args = serde_json::from_value(params)?;
            Ok(serde_json::to_value(
                api.docstore_list(&args.doctype, &args.query).await?,
            )?)
        }
        "docstore_list_json" => {
            #[derive(Deserialize)]
            struct Args {
                doctype: String,
                request: String,
            }
            let args: Args = serde_json::from_value(params)?;
            Ok(Value::String(
                api.docstore_list_json(&args.doctype, &args.request).await?,
            ))
        }
        "docstore_get" => {
            #[derive(Deserialize)]
            struct Args {
                doctype: String,
                name: String,
            }
            let args: Args = serde_json::from_value(params)?;
            Ok(serde_json::to_value(
                api.docstore_get(&args.doctype, &args.name).await?,
            )?)
        }
        "docstore_get_many" => {
            #[derive(Deserialize)]
            struct Args {
                doctype: String,
                names: Vec<String>,
            }
            let args: Args = serde_json::from_value(params)?;
            Ok(serde_json::to_value(
                api.docstore_get_many(&args.doctype, &args.names).await?,
            )?)
        }
        "docstore_create" => {
            #[derive(Deserialize)]
            struct Args {
                doctype: String,
                data: String,
            }
            let args: Args = serde_json::from_value(params)?;
            Ok(serde_json::to_value(
                api.docstore_create(&args.doctype, &args.data).await?,
            )?)
        }
        "docstore_upsert" => {
            #[derive(Deserialize)]
            struct Args {
                doctype: String,
                data: String,
            }
            let args: Args = serde_json::from_value(params)?;
            Ok(serde_json::to_value(
                api.docstore_upsert(&args.doctype, &args.data).await?,
            )?)
        }
        "docstore_update" => {
            #[derive(Deserialize)]
            struct Args {
                doctype: String,
                name: String,
                data: String,
            }
            let args: Args = serde_json::from_value(params)?;
            Ok(serde_json::to_value(
                api.docstore_update(&args.doctype, &args.name, &args.data)
                    .await?,
            )?)
        }
        "docstore_delete" => {
            #[derive(Deserialize)]
            struct Args {
                doctype: String,
                name: String,
            }
            let args: Args = serde_json::from_value(params)?;
            api.docstore_delete(&args.doctype, &args.name).await?;
            Ok(Value::Null)
        }
        "docstore_count" => {
            #[derive(Deserialize)]
            struct Args {
                doctype: String,
                query: ListDocsQuery,
            }
            let args: Args = serde_json::from_value(params)?;
            Ok(json!(api.docstore_count(&args.doctype, &args.query).await?))
        }
        "docstore_aggregate" => {
            #[derive(Deserialize)]
            struct Args {
                doctype: String,
                query: ListDocsQuery,
                group_by: Vec<String>,
                aggregates: Vec<DocAggregateSpec>,
            }
            let args: Args = serde_json::from_value(params)?;
            Ok(serde_json::to_value(
                api.docstore_aggregate(
                    &args.doctype,
                    &args.query,
                    &args.group_by,
                    &args.aggregates,
                )
                .await?,
            )?)
        }
        "docstore_apply" => {
            #[derive(Deserialize)]
            struct Args {
                ops: Vec<DocOp>,
            }
            let args: Args = serde_json::from_value(params)?;
            Ok(serde_json::to_value(api.docstore_apply(&args.ops).await?)?)
        }
        "docstore_apply_scoped" => {
            #[derive(Deserialize)]
            struct Scope {
                app: String,
                key: String,
                payload_hash: String,
                ttl_seconds: i64,
            }
            #[derive(Deserialize)]
            struct Args {
                ops: Vec<DocOp>,
                scope: Option<Scope>,
            }
            let args: Args = serde_json::from_value(params)?;
            let scope = args.scope.map(|scope| ferris_document::AppCommandScope {
                app: scope.app,
                key: scope.key,
                payload_hash: scope.payload_hash,
                ttl_seconds: scope.ttl_seconds,
            });
            Ok(serde_json::to_value(
                api.docstore_apply_scoped(&args.ops, scope.as_ref()).await?,
            )?)
        }
        "docstore_doctype_json" => {
            #[derive(Deserialize)]
            struct Args {
                doctype: String,
            }
            let args: Args = serde_json::from_value(params)?;
            Ok(Value::String(
                api.docstore_doctype_json(&args.doctype).await?,
            ))
        }
        "field_types" => Ok(serde_json::to_value(api.field_types().await)?),
        "pubsub_publish" => {
            #[derive(Deserialize)]
            struct Args {
                channel: String,
                event_type: String,
                payload: String,
            }
            let args: Args = serde_json::from_value(params)?;
            api.pubsub_publish(&args.channel, &args.event_type, &args.payload)
                .await?;
            Ok(Value::Null)
        }
        "notification_send" => {
            #[derive(Deserialize)]
            struct Args {
                to: String,
                channel: String,
                title: String,
                message: String,
            }
            let args: Args = serde_json::from_value(params)?;
            api.notification_send(&args.to, &args.channel, &args.title, &args.message)
                .await?;
            Ok(Value::Null)
        }
        "execution_context" => Ok(serde_json::to_value(api.execution_context().await?)?),
        "log" => {
            #[derive(Deserialize)]
            struct Args {
                app: String,
                level: String,
                message: String,
            }
            let args: Args = serde_json::from_value(params)?;
            api.log(&args.app, &args.level, &args.message).await?;
            Ok(Value::Null)
        }
        "naming_next" => {
            #[derive(Deserialize)]
            struct Args {
                series: String,
            }
            let args: Args = serde_json::from_value(params)?;
            Ok(Value::String(api.naming_next(&args.series).await?))
        }
        "session_current" => Ok(serde_json::to_value(api.session_current().await?)?),
        "session_can" => {
            #[derive(Deserialize)]
            struct Args {
                doctype: String,
                action: String,
                name: Option<String>,
            }
            let args: Args = serde_json::from_value(params)?;
            Ok(json!(
                api.session_can(&args.doctype, &args.action, args.name.as_deref())
                    .await?
            ))
        }
        "config_get" => {
            #[derive(Deserialize)]
            struct Args {
                plugin: String,
                key: String,
            }
            let args: Args = serde_json::from_value(params)?;
            Ok(serde_json::to_value(
                api.config_get(&args.plugin, &args.key).await?,
            )?)
        }
        "config_set" => {
            #[derive(Deserialize)]
            struct Args {
                plugin: String,
                key: String,
                value: String,
            }
            let args: Args = serde_json::from_value(params)?;
            api.config_set(&args.plugin, &args.key, &args.value).await?;
            Ok(Value::Null)
        }
        "config_list" => {
            #[derive(Deserialize)]
            struct Args {
                plugin: String,
            }
            let args: Args = serde_json::from_value(params)?;
            Ok(serde_json::to_value(api.config_list(&args.plugin).await?)?)
        }
        "config_delete" => {
            #[derive(Deserialize)]
            struct Args {
                plugin: String,
                key: String,
            }
            let args: Args = serde_json::from_value(params)?;
            api.config_delete(&args.plugin, &args.key).await?;
            Ok(Value::Null)
        }
        "cache_get" => {
            #[derive(Deserialize)]
            struct Args {
                app: String,
                key: String,
            }
            let args: Args = serde_json::from_value(params)?;
            Ok(serde_json::to_value(
                api.cache_get(&args.app, &args.key).await?,
            )?)
        }
        "cache_set" => {
            #[derive(Deserialize)]
            struct Args {
                app: String,
                key: String,
                value: String,
                ttl_seconds: Option<u32>,
            }
            let args: Args = serde_json::from_value(params)?;
            api.cache_set(&args.app, &args.key, &args.value, args.ttl_seconds)
                .await?;
            Ok(Value::Null)
        }
        "cache_delete" => {
            #[derive(Deserialize)]
            struct Args {
                app: String,
                key: String,
            }
            let args: Args = serde_json::from_value(params)?;
            Ok(json!(api.cache_delete(&args.app, &args.key).await?))
        }
        "cache_clear" => {
            #[derive(Deserialize)]
            struct Args {
                app: String,
            }
            let args: Args = serde_json::from_value(params)?;
            api.cache_clear(&args.app).await?;
            Ok(Value::Null)
        }
        "schema_get_doctype" => {
            #[derive(Deserialize)]
            struct Args {
                doctype: String,
            }
            let args: Args = serde_json::from_value(params)?;
            Ok(serde_json::to_value(
                api.schema_get_doctype(&args.doctype).await?,
            )?)
        }
        "schema_list_doctypes" => Ok(serde_json::to_value(api.schema_list_doctypes().await?)?),
        "pki_ca_cert" => Ok(Value::String(api.pki_ca_cert().await?)),
        "pki_is_revoked" => {
            #[derive(Deserialize)]
            struct Args {
                fingerprint: String,
            }
            let args: Args = serde_json::from_value(params)?;
            Ok(json!(api.pki_is_revoked(&args.fingerprint).await?))
        }
        "http_request" => {
            #[derive(Deserialize)]
            struct Args {
                request: OutboundHttpRequest,
            }
            let args: Args = serde_json::from_value(params)?;
            Ok(serde_json::to_value(
                api.http_request(&args.request).await?,
            )?)
        }
        "docstore_create_no_events" => {
            #[derive(Deserialize)]
            struct Args {
                doctype: String,
                data: String,
            }
            let args: Args = serde_json::from_value(params)?;
            Ok(serde_json::to_value(
                api.docstore_create_no_events(&args.doctype, &args.data)
                    .await?,
            )?)
        }
        "docstore_write_no_events" => {
            #[derive(Deserialize)]
            struct Args {
                doctype: String,
                data: String,
            }
            let args: Args = serde_json::from_value(params)?;
            Ok(serde_json::to_value(
                api.docstore_write_no_events(&args.doctype, &args.data)
                    .await?,
            )?)
        }
        "docstore_update_no_events" => {
            #[derive(Deserialize)]
            struct Args {
                doctype: String,
                name: String,
                data: String,
            }
            let args: Args = serde_json::from_value(params)?;
            Ok(serde_json::to_value(
                api.docstore_update_no_events(&args.doctype, &args.name, &args.data)
                    .await?,
            )?)
        }
        "docstore_delete_no_events" => {
            #[derive(Deserialize)]
            struct Args {
                doctype: String,
                name: String,
            }
            let args: Args = serde_json::from_value(params)?;
            api.docstore_delete_no_events(&args.doctype, &args.name)
                .await?;
            Ok(Value::Null)
        }
        "docstore_bulk_create" => {
            #[derive(Deserialize)]
            struct Args {
                doctype: String,
                records: Vec<String>,
            }
            let args: Args = serde_json::from_value(params)?;
            Ok(serde_json::to_value(
                api.docstore_bulk_create(&args.doctype, &args.records)
                    .await?,
            )?)
        }
        "docstore_bulk_create_no_events" => {
            #[derive(Deserialize)]
            struct Args {
                doctype: String,
                records: Vec<String>,
            }
            let args: Args = serde_json::from_value(params)?;
            Ok(serde_json::to_value(
                api.docstore_bulk_create_no_events(&args.doctype, &args.records)
                    .await?,
            )?)
        }
        "docstore_rename" => {
            #[derive(Deserialize)]
            struct Args {
                doctype: String,
                name: String,
                new_name: String,
            }
            let args: Args = serde_json::from_value(params)?;
            Ok(serde_json::to_value(
                api.docstore_rename(&args.doctype, &args.name, &args.new_name)
                    .await?,
            )?)
        }
        "docstore_set_docstatus" => {
            #[derive(Deserialize)]
            struct Args {
                doctype: String,
                name: String,
                action: String,
            }
            let args: Args = serde_json::from_value(params)?;
            Ok(serde_json::to_value(
                api.docstore_set_docstatus(&args.doctype, &args.name, &args.action)
                    .await?,
            )?)
        }
        "session_can_many" => {
            #[derive(Deserialize)]
            struct Args {
                checks: Vec<(String, String, Option<String>)>,
            }
            let args: Args = serde_json::from_value(params)?;
            Ok(json!(api.session_can_many(&args.checks).await?))
        }
        "scheduler_schedule" => {
            #[derive(Deserialize)]
            struct Args {
                plugin: String,
                record: String,
            }
            let args: Args = serde_json::from_value(params)?;
            Ok(Value::String(
                api.scheduler_schedule(&args.plugin, &args.record).await?,
            ))
        }
        "scheduler_enqueue" => {
            #[derive(Deserialize)]
            struct Args {
                plugin: String,
                job_type: String,
                payload: String,
            }
            let args: Args = serde_json::from_value(params)?;
            api.scheduler_enqueue(&args.plugin, &args.job_type, &args.payload)
                .await?;
            Ok(Value::Null)
        }
        "scheduler_enqueue_id" => {
            #[derive(Deserialize)]
            struct Args {
                plugin: String,
                job_type: String,
                payload: String,
            }
            let args: Args = serde_json::from_value(params)?;
            Ok(Value::String(
                api.scheduler_enqueue_id(&args.plugin, &args.job_type, &args.payload)
                    .await?,
            ))
        }
        "scheduler_job_status" => {
            #[derive(Deserialize)]
            struct Args {
                plugin: String,
                job_id: String,
            }
            let args: Args = serde_json::from_value(params)?;
            Ok(serde_json::to_value(
                api.scheduler_job_status(&args.plugin, &args.job_id).await?,
            )?)
        }
        "scheduler_cancel" => {
            #[derive(Deserialize)]
            struct Args {
                plugin: String,
                schedule_id: String,
            }
            let args: Args = serde_json::from_value(params)?;
            api.scheduler_cancel(&args.plugin, &args.schedule_id)
                .await?;
            Ok(Value::Null)
        }
        "scheduler_list" => {
            #[derive(Deserialize)]
            struct Args {
                plugin: String,
            }
            let args: Args = serde_json::from_value(params)?;
            Ok(serde_json::to_value(
                api.scheduler_list(&args.plugin).await?,
            )?)
        }
        "process_run" => {
            #[derive(Deserialize)]
            struct Args {
                app: String,
                program: String,
                argv: Vec<String>,
                env: Vec<(String, String)>,
                cwd: Option<String>,
                stdin: Option<Vec<u8>>,
                timeout_ms: Option<u32>,
            }
            let args: Args = serde_json::from_value(params)?;
            let spec = ProcessSpec {
                program: args.program,
                args: args.argv,
                env: args.env,
                cwd: args.cwd,
                stdin: args.stdin,
                timeout_ms: args.timeout_ms,
            };
            let out = api.process_run(&args.app, &spec).await?;
            Ok(json!({
                "status": out.status,
                "stdout": out.stdout,
                "stderr": out.stderr,
                "timed_out": out.timed_out,
            }))
        }
        "process_spawn" => {
            #[derive(Deserialize)]
            struct Args {
                app: String,
                program: String,
                argv: Vec<String>,
                env: Vec<(String, String)>,
                cwd: Option<String>,
                stdin: Option<Vec<u8>>,
                timeout_ms: Option<u32>,
            }
            let args: Args = serde_json::from_value(params)?;
            let spec = ProcessSpec {
                program: args.program,
                args: args.argv,
                env: args.env,
                cwd: args.cwd,
                stdin: args.stdin,
                timeout_ms: args.timeout_ms,
            };
            Ok(Value::String(api.process_spawn(&args.app, &spec).await?))
        }
        "process_wait" => {
            #[derive(Deserialize)]
            struct Args {
                app: String,
                process_id: String,
            }
            let args: Args = serde_json::from_value(params)?;
            let out = api.process_wait(&args.app, &args.process_id).await?;
            Ok(json!({
                "status": out.status,
                "stdout": out.stdout,
                "stderr": out.stderr,
                "timed_out": out.timed_out,
            }))
        }
        "process_kill" => {
            #[derive(Deserialize)]
            struct Args {
                app: String,
                process_id: String,
            }
            let args: Args = serde_json::from_value(params)?;
            api.process_kill(&args.app, &args.process_id).await?;
            Ok(Value::Null)
        }
        "pki_sign_csr" => {
            #[derive(Deserialize)]
            struct Args {
                plugin: String,
                csr_der_b64: String,
                ttl_seconds: u32,
            }
            let args: Args = serde_json::from_value(params)?;
            Ok(Value::String(
                api.pki_sign_csr(&args.plugin, &args.csr_der_b64, args.ttl_seconds)
                    .await?,
            ))
        }
        "pki_sign_csr_usage" => {
            #[derive(Deserialize)]
            struct Args {
                plugin: String,
                csr_der_b64: String,
                ttl_seconds: u32,
                usage: String,
            }
            let args: Args = serde_json::from_value(params)?;
            let usage = match args.usage.as_str() {
                "client" => CertUsage::Client,
                "server" => CertUsage::Server,
                other => anyhow::bail!("unknown cert usage `{other}`"),
            };
            Ok(Value::String(
                api.pki_sign_csr_usage(&args.plugin, &args.csr_der_b64, args.ttl_seconds, usage)
                    .await?,
            ))
        }
        "pki_revoke" => {
            #[derive(Deserialize)]
            struct Args {
                plugin: String,
                fingerprint: String,
            }
            let args: Args = serde_json::from_value(params)?;
            api.pki_revoke(&args.plugin, &args.fingerprint).await?;
            Ok(Value::Null)
        }
        "streams_info" => {
            #[derive(Deserialize)]
            struct Args {
                stream_id: String,
            }
            let args: Args = serde_json::from_value(params)?;
            Ok(serde_json::to_value(
                api.streams_info(&args.stream_id).await?,
            )?)
        }
        "streams_state" => {
            #[derive(Deserialize)]
            struct Args {
                stream_id: String,
            }
            let args: Args = serde_json::from_value(params)?;
            Ok(serde_json::to_value(
                api.streams_state(&args.stream_id).await?,
            )?)
        }
        "streams_set_state" => {
            #[derive(Deserialize)]
            struct Args {
                stream_id: String,
                pending: Vec<u8>,
            }
            let args: Args = serde_json::from_value(params)?;
            api.streams_set_state(&args.stream_id, &args.pending)
                .await?;
            Ok(Value::Null)
        }
        other => anyhow::bail!("RPC method `{other}` is not implemented by the host"),
    }
}

/// Build a `RealHostApi` over a database, for the supervisor.
///
/// # Errors
///
/// The database cannot be opened.
pub fn host_api(db: ferris_db::Db) -> Result<Arc<dyn HostApi>> {
    ferris_schema::doctypes::register_doctypes();
    Ok(Arc::new(ferris_wasm::RealHostApi::new(db)))
}
