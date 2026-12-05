use super::checks::{
    check_logs_dir, check_redis, check_sqlite_single_writer, check_worker_stack, redis_required,
};
use super::features::check_features;
use super::migrations::{Migrations, check_migrations, inspect_migrations};
use crate::config::{CliConfig, SERVER_MIN_CONNECTIONS};

/// Scratch directory per test, since `cargo test` runs them in threads.
fn scratch(name: &str) -> std::path::PathBuf {
    let dir = std::env::temp_dir().join(format!("ferris-doctor-{}-{name}", std::process::id()));
    std::fs::remove_dir_all(&dir).ok();
    std::fs::create_dir_all(&dir).unwrap();
    dir
}

#[test]
fn a_bench_without_logs_is_a_warning_not_a_failure() {
    let dir = scratch("logs");
    std::fs::create_dir_all(dir.join("apps")).unwrap();
    let missing = check_logs_dir(&dir);
    assert!(!missing.passed);
    assert!(!missing.critical, "an old bench must still pass");
    assert!(
        missing.message.contains("ferris init"),
        "{}",
        missing.message
    );

    std::fs::create_dir_all(dir.join("logs")).unwrap();
    let present = check_logs_dir(&dir);
    assert!(present.passed, "{}", present.message);

    // A standalone app has no bench and needs no logs/ directory.
    let standalone = scratch("logs-standalone");
    assert!(check_logs_dir(&standalone).passed);

    std::fs::remove_dir_all(&dir).unwrap();
    std::fs::remove_dir_all(&standalone).unwrap();
}

#[test]
fn a_missing_migrations_dir_is_not_a_failed_check() {
    let dir = scratch("no-migrations");
    assert_eq!(
        inspect_migrations(&dir.join("migrations")),
        Migrations::Missing
    );

    let check = check_migrations(&dir);
    assert!(check.passed, "{}", check.message);
    assert!(
        check.message.contains("generated from doctypes"),
        "{}",
        check.message
    );
    std::fs::remove_dir_all(&dir).unwrap();
}

#[test]
fn a_subdirectory_is_not_a_migration() {
    let dir = scratch("subdirectory");
    let migrations = dir.join("migrations");
    std::fs::create_dir_all(migrations.join("0001_init")).unwrap();
    std::fs::write(migrations.join("0002_add_status.sql"), "select 1;").unwrap();

    // `entries.count()` said "2 migration file(s)" here, one of which was a
    // directory that held no migration.
    assert_eq!(
        inspect_migrations(&migrations),
        Migrations::Found {
            files: 1,
            unreadable: vec![]
        }
    );
    let check = check_migrations(&dir);
    assert!(
        check.message.contains("1 migration file(s)"),
        "{}",
        check.message
    );
    std::fs::remove_dir_all(&dir).unwrap();
}

#[test]
fn a_migrations_path_that_is_a_file_is_not_an_empty_dir() {
    let dir = scratch("migrations-is-a-file");
    // `read_dir` on a file fails, and the old code reported that as the
    // reassuring "no migrations/ dir".
    std::fs::write(dir.join("migrations"), "not a directory").unwrap();

    match inspect_migrations(&dir.join("migrations")) {
        Migrations::Unreadable(why) => assert!(why.contains("cannot read"), "{why}"),
        other => panic!("a file where migrations/ should be is unreadable, got {other:?}"),
    }

    let check = check_migrations(&dir);
    assert!(
        !check.passed,
        "a directory nobody could look in is not fine"
    );
    assert!(
        !check.critical,
        "but it does not stop the project from building"
    );
    std::fs::remove_dir_all(&dir).unwrap();
}

/// A scaffolded config turns realtime on, so Redis is needed even when the
/// URL is the untouched default. The old condition made every fresh project
/// fail this check while claiming the opposite in its message.
#[test]
fn a_scaffolded_project_does_need_redis() {
    let config = CliConfig::default();
    assert!(config.realtime.enabled, "realtime is on by default");
    assert!(
        redis_required(&config),
        "with realtime on, Redis is not optional"
    );
}

#[test]
fn redis_is_optional_once_realtime_is_off() {
    let mut config = CliConfig::default();
    assert!(redis_required(&config), "realtime is on by default");

    // The job queue no longer needs Redis (R-FW-1a): it runs on the durable
    // `jobs` table alone, so turning realtime off makes Redis optional.
    config.realtime.enabled = false;
    assert!(
        !redis_required(&config),
        "only realtime hard-requires Redis"
    );

    // And then the check says so instead of pretending it checked something.
    let check = check_redis(&config);
    assert!(check.passed);
    assert!(
        check.message.contains("realtime is disabled"),
        "{}",
        check.message
    );
}

/// The worker stack is critical: a value below the floor cannot build the
/// runtime, and one below the default is reported instead of silently accepted.
#[test]
fn the_worker_stack_check_reports_value_and_warning() {
    let default = CliConfig::default();
    let check = check_worker_stack(&default);
    assert!(check.passed, "{}", check.message);
    assert!(check.critical);
    assert!(
        check.message.contains("worker_stack_mb=16"),
        "{}",
        check.message
    );
    assert!(!check.message.contains("below"), "{}", check.message);

    let mut smaller = CliConfig::default();
    smaller.runtime.worker_stack_mb = 8;
    let check = check_worker_stack(&smaller);
    assert!(check.passed, "8 MiB is a deliberate, valid choice");
    assert!(
        check.message.contains("below the 16 MiB default"),
        "{}",
        check.message
    );

    let mut invalid = CliConfig::default();
    invalid.runtime.worker_stack_mb = 1;
    let check = check_worker_stack(&invalid);
    assert!(!check.passed);
    assert!(check.critical);
    assert!(check.message.contains("minimum"), "{}", check.message);
}

#[test]
fn an_enabled_feature_with_no_url_is_reported_not_passed() {
    let mut config = CliConfig::default();
    config.redis.url = String::new();
    let check = check_redis(&config);
    assert!(!check.passed, "an empty url is not a working Redis");
    assert!(
        check.message.contains("redis.url is empty"),
        "{}",
        check.message
    );
}

/// A config that asks for nothing, so the feature check answers the same way
/// whatever features the test binary was compiled with.
fn quiet_features() -> CliConfig {
    let mut config = CliConfig::default();
    config.features.realtime = false;
    config.features.jobs = false;
    config.features.scheduler = false;
    config.features.email = false;
    config.features.files = false;
    config.features.print = false;
    config.features.report = false;
    config.features.webhooks = false;
    config
}

#[test]
fn the_feature_check_always_prints_both_sides() {
    let config = quiet_features();
    let check = check_features(&config);

    assert!(check.passed, "{}", check.message);
    assert!(
        check.critical,
        "a boot-blocking condition is a critical check even when it passes"
    );
    assert!(check.message.contains("compiled:"), "{}", check.message);
    assert!(check.message.contains("configured:"), "{}", check.message);
}

/// A PostgreSQL install keeps its configured pool size, so the SQLite check has
/// nothing to say.
#[test]
fn the_sqlite_writer_check_is_not_applicable_to_postgres() {
    let check = check_sqlite_single_writer(&CliConfig::default());
    assert!(check.passed, "{}", check.message);
    assert!(
        check.message.contains("not applicable"),
        "{}",
        check.message
    );
}

/// Worker + scheduler over SQLite with a larger configured pool is the shape the
/// audit saw: if the driver clamps `max_connections` below the configured value,
/// the config is lying and a second process against the file would block the
/// API. The check must report both numbers and flag the clamp when it happens.
#[test]
fn worker_plus_scheduler_over_sqlite_reports_the_effective_pool() {
    let mut config = CliConfig::default();
    config.database.r#type = "sqlite".into();
    config.database.max_connections = 20;
    config.server.roles = vec!["api".into(), "worker".into(), "scheduler".into()];

    let check = check_sqlite_single_writer(&config);
    assert!(!check.critical, "a warning must not block the boot");
    let database =
        crate::commands::db_map::core_database(&config.database, config.database.name.clone())
            .expect("the default SQLite config maps");
    let effective = ferris_db::effective_max_connections(&database).max(1);
    let server_min = SERVER_MIN_CONNECTIONS.min(effective);
    assert!(
        check
            .message
            .contains(&format!("effective pool {effective}, configured 20")),
        "{}",
        check.message
    );
    assert!(
        check.message.contains(&format!(
            "server minimum {SERVER_MIN_CONNECTIONS} clamped to {server_min}"
        )),
        "{}",
        check.message
    );
    if effective < 20 {
        assert!(!check.passed, "{}", check.message);
        assert!(
            check
                .message
                .contains(&format!("effective size of {effective}")),
            "{}",
            check.message
        );
        assert!(check.message.contains("PostgreSQL"), "{}", check.message);
    } else {
        assert!(
            check.passed,
            "no clamp: the pool keeps its configured size ({})",
            check.message
        );
        assert!(check.message.contains("SQLite pool"), "{}", check.message);
    }
}

/// A one-connection SQLite config with the background roles in the same process
/// is the supported shape and passes.
#[test]
fn a_single_writer_sqlite_config_passes() {
    let mut config = CliConfig::default();
    config.database.r#type = "sqlite".into();
    config.database.max_connections = 1;
    config.server.roles = vec!["all".into()];

    let check = check_sqlite_single_writer(&config);
    assert!(check.passed, "{}", check.message);
    assert!(
        check.message.contains("SQLite pool: 1 connection(s)"),
        "{}",
        check.message
    );
    assert!(
        check.message.contains("server minimum 5 clamped to 1"),
        "{}",
        check.message
    );
}

/// An API-only SQLite process does not race a background writer, whatever the
/// configured pool size says.
#[test]
fn an_api_only_sqlite_process_is_not_flagged() {
    let mut config = CliConfig::default();
    config.database.r#type = "sqlite".into();
    config.database.max_connections = 20;
    config.server.roles = vec!["api".into(), "web".into()];

    let check = check_sqlite_single_writer(&config);
    assert!(check.passed, "{}", check.message);
}
