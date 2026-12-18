//! `ferris version anchor|verify`: Ed25519-signed anchor of the version log.

use super::{VersionArgs, VersionCommand};
use crate::config::CliConfig;
use anyhow::Result;

pub fn run(args: VersionArgs, config: &CliConfig) -> Result<()> {
    let rt = crate::runtime::block_on_runtime(Some(2))?;
    let database = super::db_map::core_database(&config.database, config.database.name.clone())?;

    match args.command {
        VersionCommand::Anchor { key, out } => {
            let out =
                out.unwrap_or_else(|| config.source.project_dir.join("version-anchor.ndjson"));
            rt.block_on(async {
                let pool = ferris_db::create_pool(&database).await?;
                let key_bytes = tokio::fs::read(&key).await?;
                let record =
                    ferris_document::version_anchor::anchor_version_log(&pool, &key_bytes, &out)
                        .await?;
                let public = ferris_document::version_anchor::public_key_base64(&key_bytes)?;
                println!("{}", out.display());
                println!("tip_count: {}", record.tip_count);
                println!("digest: {}", record.digest);
                println!("key_id: {}", record.key_id);
                println!("public_key: {}", public);
                Ok::<(), anyhow::Error>(())
            })?;
            Ok(())
        }
        VersionCommand::Verify { anchor, pubkey } => {
            let path =
                anchor.unwrap_or_else(|| config.source.project_dir.join("version-anchor.ndjson"));
            rt.block_on(async {
                let pool = ferris_db::create_pool(&database).await?;
                let record = ferris_document::version_anchor::read_last_anchor(&path)
                    .await?
                    .ok_or_else(|| anyhow::anyhow!("no anchor in {}", path.display()))?;
                let pubkey = if std::path::Path::new(&pubkey).is_file() {
                    tokio::fs::read_to_string(&pubkey).await?.trim().to_string()
                } else {
                    pubkey.trim().to_string()
                };
                let ok =
                    ferris_document::version_anchor::verify_version_log(&pool, &record, &pubkey)
                        .await?;
                if !ok {
                    return Err(anyhow::anyhow!("version anchor verification failed"));
                }
                println!(
                    "verified {} tips; digest {}",
                    record.tip_count, record.digest
                );
                Ok::<(), anyhow::Error>(())
            })?;
            Ok(())
        }
    }
}
