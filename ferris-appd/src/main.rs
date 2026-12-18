//! `ferris-appd` — one WASM app in its own OS process.
//!
//! The host supervisor spawns this binary with a control socket and a
//! component. The process only serves that app; the host keeps its workers for
//! HTTP, auth and IPC.

use std::path::PathBuf;

use anyhow::{Context, Result};

struct Args {
    control: PathBuf,
    rpc: PathBuf,
    worlds: Option<PathBuf>,
    component: PathBuf,
    app: String,
}

fn parse_args() -> Result<Args> {
    let mut control = None;
    let mut rpc = None;
    let mut worlds = None;
    let mut component = None;
    let mut app = None;
    let mut args = std::env::args().skip(1);
    while let Some(flag) = args.next() {
        match flag.as_str() {
            "--control" => control = args.next().map(PathBuf::from),
            "--rpc" => rpc = args.next().map(PathBuf::from),
            "--worlds" => worlds = args.next().map(PathBuf::from),
            "--component" => component = args.next().map(PathBuf::from),
            "--app" => app = args.next(),
            other => anyhow::bail!("unknown argument `{other}`"),
        }
    }
    Ok(Args {
        control: control.context("--control is required")?,
        rpc: rpc.context("--rpc is required")?,
        worlds,
        component: component.context("--component is required")?,
        app: app.context("--app is required")?,
    })
}

#[tokio::main(flavor = "current_thread")]
async fn main() -> Result<()> {
    let args = parse_args()?;
    Box::pin(ferris_appd::worker::run(
        &args.control,
        &args.rpc,
        args.worlds.as_deref(),
        &args.component,
        &args.app,
    ))
    .await
    .with_context(|| format!("app `{}` worker failed", args.app))
}
