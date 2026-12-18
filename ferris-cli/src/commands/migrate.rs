//! Migration command.
//!
//! Runs real schema migrations in-process using [`ferris_schema::MigrationRunner`]
//! against the database configured in `config/ferris.toml`. No shell-outs to
//! separate migration binaries.

use super::db_map::core_database;
use super::*;
use crate::config::CliConfig;
use tracing::{error, info};

pub fn run(args: super::MigrateArgs, config: &CliConfig) -> Result<()> {
    let rt = crate::runtime::block_on_runtime(Some(2))?;
    let plugins = super::plugin_world::plugins_dir(&config.source.project_dir, &config.apps);

    // A standalone source app keeps its durable metadata in `world/`; mirror it
    // into the runtime world before applying, so `ferris migrate` consumes the
    // same source `ferris dev` watches (without a manual copy step).
    if !args.dry_run
        && config.apps.wasm_dir == std::path::Path::new("plugins")
        && config.source.project_dir.join("Cargo.toml").is_file()
        && config
            .source
            .project_dir
            .join(ferris_core::site::TEMPLATE_WORLD)
            .is_dir()
    {
        let package = super::build::package_name(&config.source.project_dir)?;
        let world = ferris_core::plugins::ensure_world_at(&plugins, &package)?;
        super::plugin_world::ship_metadata(&config.source.project_dir, &world)?;
    }

    rt.block_on(async {
        let database = core_database(&config.database, config.database.name.clone())?;

        let pool = ferris_db::create_pool(&database).await?;

        // The runner takes the dialect from the pool it will migrate, so the
        // two cannot disagree. A doctype that cannot be turned into SQL is an
        // error: dropping the result here used to migrate without that table
        // and report success.
        let mut runner = ferris_schema::MigrationRunner::for_db(&pool);
        runner.add_schema_migrations()?;

        if args.dry_run {
            let pending = runner.pending(&pool).await?;
            if pending.is_empty() {
                info!("No pending migrations.");
            } else {
                info!("Pending migrations (dry run, not applied):");
                for m in &pending {
                    println!("  {:>9}  {}", m.version, m.name);
                }
                info!("{} migration(s) pending.", pending.len());
            }
            return Ok(());
        }

        if args.force {
            info!("Running migrations with --force (checksum drift downgraded to warnings)...");
        } else {
            info!("Running migrations...");
        }

        let results = if args.force {
            runner.run_forced(&pool, args.target).await?
        } else {
            runner.run(&pool, args.target).await?
        };

        if results.is_empty() {
            info!("No pending migrations to apply.");
        }
        for result in &results {
            if result.success {
                info!(
                    "  ✓ {} ({}) in {}ms",
                    result.version, result.name, result.execution_time_ms
                );
            } else {
                error!(
                    "  ✗ {} ({}) failed: {}",
                    result.version,
                    result.name,
                    result.error.as_deref().unwrap_or("unknown error")
                );
            }
        }

        let failed = results.iter().filter(|r| !r.success).count();
        if failed > 0 {
            return Err(anyhow::anyhow!("{failed} migration(s) failed"));
        }

        // The app's file metadata is the source of truth at deploy time:
        // `doctypes/`, its exported `customizations/` and the fixtures/reports/
        // scripts rows are applied in the contract's order, one report per app.
        // `serve` only applies the bundle, so a Desk edit not yet exported is
        // never reverted by a restart.
        let applied = super::plugin_world::apply_all_metadata(
            &pool,
            &plugins,
            &config.apps.enabled,
            super::plugin_world::Customizations::Apply,
        )
        .await?;
        // Base workflows and stored `Workflow` rows are part of the migrated
        // state even when no app ships metadata.
        ferris_document::ensure_base_capabilities(&pool).await?;
        ferris_document::reload_workflows(&pool).await?;
        for world in &applied {
            info!(
                "Applied app `{}` metadata from {}: {}; {} customization(s); \
                 {} scheduler entry(ies).",
                world.bundle.app,
                plugins.display(),
                super::plugin_world::counters_line(&world.report),
                world.customizations,
                world.schedules
            );
        }

        Ok(())
    })?;

    // Schema and metadata are migrated: let every enabled app run its own
    // `app-migrate` hook. A failure fails the command; an app that does not
    // implement the id answers 404 and is skipped. The pool is reopened because
    // the one above belongs to the async scope. `--dry-run` never executes a
    // hook: it would prepare the app while the command promised not to apply
    // anything.
    #[cfg(feature = "wasm")]
    {
        if !args.dry_run {
            let database = core_database(&config.database, config.database.name.clone())?;
            let pool = rt.block_on(ferris_db::create_pool(&database))?;
            super::app_hooks::run_all(
                &rt,
                &pool,
                &plugins,
                &config.apps.enabled,
                ferris_wasm::LifecycleHook::Migrate,
                |_| (None, None),
            )?;
            for app in &config.apps.enabled {
                super::lifecycle::record(Some(&pool), app, "migrate");
            }
        }
    }
    Ok(())
}
