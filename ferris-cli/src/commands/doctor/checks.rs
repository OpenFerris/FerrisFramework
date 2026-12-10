//! One check per concern: toolchain, project layout, hub services, secrets.

use std::path::{Path, PathBuf};
use std::process::Command;

use crate::config::{CliConfig, SERVER_MIN_CONNECTIONS};

use super::health::HealthCheck;

/// A site directory is recognised by its `site_config.json`; it is neither a
/// crate nor a bench root, so the project checks branch on it.
fn is_site_dir(cwd: &Path) -> bool {
    cwd.join("site_config.json").is_file()
}

/// Report the guest resource policy.
///
/// There are no budgets, ceilings or pool sizes to validate: the runtime is
/// unbounded and the process is the failure unit. The check stays so the
/// operator sees the policy (and the backtrace switch) in `ferris doctor`.
pub(super) fn check_wasm_budgets(config: &CliConfig) -> HealthCheck {
    HealthCheck {
        name: "WASM resources".to_string(),
        passed: true,
        message: format!(
            "{}; backtraces={}",
            config.wasm.policy_summary(),
            config.wasm.backtraces
        ),
        critical: true,
    }
}

/// The process runtime's worker stack. A value below the configured minimum
/// cannot build a runtime at all; one below the 16 MiB default is accepted but
/// reported, because it reopens the `data.apply` overflow this setting exists
/// to close.
pub(super) fn check_worker_stack(config: &CliConfig) -> HealthCheck {
    let configured = config.runtime.worker_stack_mb;
    match config.runtime.stack_bytes() {
        Ok(bytes) => {
            let mut message = format!(
                "worker_stack_mb={configured} ({bytes} bytes); configured by [runtime] or \
                 FERRIS_WORKER_STACK_MB"
            );
            if let Some(warning) = config.runtime.below_default_warning() {
                message.push_str(" — ");
                message.push_str(&warning);
            }
            HealthCheck {
                name: "Runtime worker stack".to_string(),
                passed: true,
                message,
                critical: true,
            }
        }
        Err(message) => HealthCheck {
            name: "Runtime worker stack".to_string(),
            passed: false,
            message,
            critical: true,
        },
    }
}

pub(super) fn check_rust_toolchain() -> HealthCheck {
    match Command::new("rustc").arg("--version").output() {
        Ok(out) if out.status.success() => HealthCheck {
            name: "Rust toolchain".to_string(),
            passed: true,
            message: format!("rustc {}", String::from_utf8_lossy(&out.stdout).trim()),
            critical: true,
        },
        _ => HealthCheck {
            name: "Rust toolchain".to_string(),
            passed: false,
            message: "rustc not found or failed".to_string(),
            critical: true,
        },
    }
}

pub(super) fn check_cargo() -> HealthCheck {
    match Command::new("cargo").arg("--version").output() {
        Ok(out) if out.status.success() => HealthCheck {
            name: "Cargo".to_string(),
            passed: true,
            message: format!("cargo {}", String::from_utf8_lossy(&out.stdout).trim()),
            critical: true,
        },
        _ => HealthCheck {
            name: "Cargo".to_string(),
            passed: false,
            message: "cargo not found or failed".to_string(),
            critical: true,
        },
    }
}

/// Every installed app's translation catalogues parse and cover the declared
/// locales.
///
/// The boot skips a broken file (a translation must not take a site down), so a
/// typo would otherwise only show as an English label in one language.
pub(super) fn check_locales(bench_root: &Path) -> HealthCheck {
    let apps = bench_root.join("apps");
    let mut catalogues = 0_usize;
    let mut broken: Vec<String> = Vec::new();
    if let Ok(entries) = std::fs::read_dir(&apps) {
        let mut apps: Vec<_> = entries
            .flatten()
            .filter(|entry| entry.path().is_dir())
            .collect();
        apps.sort_by_key(std::fs::DirEntry::file_name);
        for app in apps {
            match crate::commands::app_catalogues::validate(&app.path(), None) {
                Ok(tags) => catalogues += tags.len(),
                Err(error) => {
                    broken.push(format!("{}: {error}", app.file_name().to_string_lossy()))
                }
            }
        }
    }

    if broken.is_empty() {
        HealthCheck {
            name: "App catalogues".to_string(),
            passed: true,
            message: if catalogues == 0 {
                "no app translation catalogues installed".to_string()
            } else {
                format!("{catalogues} catalogue(s) are valid")
            },
            critical: true,
        }
    } else {
        HealthCheck {
            name: "App catalogues".to_string(),
            passed: false,
            message: broken.join("; "),
            // A skipped file degrades one language, it does not stop the boot.
            critical: false,
        }
    }
}

pub(super) fn check_cargo_toml(cwd: &Path, bench_root: &Path) -> HealthCheck {
    if is_site_dir(cwd) {
        return HealthCheck {
            name: "Cargo.toml".to_string(),
            passed: true,
            message: "site directory: the app crates live under apps/".to_string(),
            critical: true,
        };
    }
    let path = cwd.join("Cargo.toml");
    if path.is_file() {
        HealthCheck {
            name: "Cargo.toml".to_string(),
            passed: true,
            message: "found".to_string(),
            critical: true,
        }
    } else if cwd == bench_root && bench_root.join("apps").is_dir() {
        HealthCheck {
            name: "Cargo.toml".to_string(),
            passed: true,
            message: "bench root: app crates live under apps/".to_string(),
            critical: true,
        }
    } else {
        HealthCheck {
            name: "Cargo.toml".to_string(),
            passed: false,
            message: "not found in current directory".to_string(),
            critical: true,
        }
    }
}

pub(super) fn check_project_structure(cwd: &Path, bench_root: &Path) -> HealthCheck {
    // Two layouts: the bench root owns `apps/` + `sites/`; an app directory
    // owns `src/` + `wit/`. Requiring `config/` inside every app is why doctor
    // failed on the scaffold once the bench config moved to the root.
    if cwd == bench_root {
        let missing: Vec<&str> = ["apps", "sites"]
            .into_iter()
            .filter(|dir| !cwd.join(dir).is_dir())
            .collect();
        return if missing.is_empty() {
            HealthCheck {
                name: "Project structure".to_string(),
                passed: true,
                message: "bench layout: apps/ and sites/ present".to_string(),
                critical: true,
            }
        } else {
            HealthCheck {
                name: "Project structure".to_string(),
                passed: false,
                message: format!("missing bench directories: {}", missing.join(", ")),
                critical: true,
            }
        };
    }

    if is_site_dir(cwd) {
        let missing: Vec<&str> = ["private", "plugins"]
            .into_iter()
            .filter(|dir| !cwd.join(dir).is_dir())
            .collect();
        return if missing.is_empty() {
            HealthCheck {
                name: "Project structure".to_string(),
                passed: true,
                message: "site layout: private/ and plugins/ present".to_string(),
                critical: true,
            }
        } else {
            HealthCheck {
                name: "Project structure".to_string(),
                passed: false,
                message: format!("missing site directories: {}", missing.join(", ")),
                critical: true,
            }
        };
    }

    let missing_src = !cwd.join("src").is_dir();
    let wit_message = if cwd.join("wit/ferris.wit").is_file() {
        "WIT interface present".to_string()
    } else {
        "wit/ferris.wit missing (components are built from it)".to_string()
    };
    if missing_src {
        HealthCheck {
            name: "Project structure".to_string(),
            passed: false,
            message: format!("missing directory: src ({wit_message})"),
            critical: true,
        }
    } else {
        HealthCheck {
            name: "Project structure".to_string(),
            passed: true,
            message: format!("src/ present; {wit_message}"),
            critical: true,
        }
    }
}

/// The WIT copy must match the contract this binary links.
///
/// A stale `wit/ferris.wit` compiles cleanly and produces a component the host
/// refuses to instantiate. Catching it here is the difference between a
/// five-second fix and a server that will not boot.
pub(super) fn check_wit_version(cwd: &Path, bench_root: &Path) -> HealthCheck {
    if is_site_dir(cwd) {
        return HealthCheck {
            name: "WIT version".to_string(),
            passed: true,
            message: "site directory: each app's wit/ferris.wit is checked in apps/".to_string(),
            critical: true,
        };
    }
    if cwd == bench_root {
        return HealthCheck {
            name: "WIT version".to_string(),
            passed: true,
            message: "bench root: each app carries its own wit/ferris.wit".to_string(),
            critical: true,
        };
    }
    let path = cwd.join("wit/ferris.wit");
    let Ok(text) = std::fs::read_to_string(&path) else {
        return HealthCheck {
            name: "WIT version".to_string(),
            passed: false,
            message: format!("{} not found", path.display()),
            critical: true,
        };
    };
    let expected = env!("CARGO_PKG_VERSION");
    let Some(found) = text.lines().find_map(|line| {
        line.trim()
            .strip_prefix("package ferris:framework@")
            .and_then(|rest| rest.trim_end_matches(';').split_whitespace().next())
            .map(str::to_string)
    }) else {
        return HealthCheck {
            name: "WIT version".to_string(),
            passed: false,
            message: "wit/ferris.wit has no `package ferris:framework@<version>;` line".to_string(),
            critical: true,
        };
    };
    if found == expected {
        HealthCheck {
            name: "WIT version".to_string(),
            passed: true,
            message: format!("contract {found} matches the host"),
            critical: true,
        }
    } else {
        HealthCheck {
            name: "WIT version".to_string(),
            passed: false,
            message: format!(
                "wit/ferris.wit is {found} but this ferris links {expected}; \
                 copy the host's ferris-wasm/wit/ferris.wit and rebuild"
            ),
            critical: true,
        }
    }
}

/// The bench's log directory.
///
/// Logs still go to stdout by default; `logs/` is where a supervisor, systemd
/// or an operator redirects them. A missing directory is a warning, not a
/// failed boot: an older bench keeps working.
pub(super) fn check_logs_dir(bench_root: &Path) -> HealthCheck {
    if !bench_root.join("apps").is_dir() && !bench_root.join("sites").is_dir() {
        return HealthCheck {
            name: "Logs directory".to_string(),
            passed: true,
            message: "not a bench root: no logs/ expected".to_string(),
            critical: false,
        };
    }
    let path = bench_root.join("logs");
    if path.is_dir() {
        HealthCheck {
            name: "Logs directory".to_string(),
            passed: true,
            message: format!("{} present", path.display()),
            critical: false,
        }
    } else {
        HealthCheck {
            name: "Logs directory".to_string(),
            passed: false,
            message: format!(
                "{} missing; run `ferris init` (or create it) if a supervisor redirects logs there",
                path.display()
            ),
            critical: false,
        }
    }
}

pub(super) fn check_config_files(config_path: &Path) -> HealthCheck {
    if config_path.is_file() {
        HealthCheck {
            name: "Config files".to_string(),
            passed: true,
            message: format!("{} present", config_path.display()),
            critical: true,
        }
    } else {
        HealthCheck {
            name: "Config files".to_string(),
            passed: false,
            message: format!("{} not found", config_path.display()),
            critical: true,
        }
    }
}

pub(super) fn check_database(config: &CliConfig) -> HealthCheck {
    use crate::commands::db_map::{core_database, is_sqlite, sqlite_file};

    if is_sqlite(&config.database) {
        let path = sqlite_file(&config.database);
        let existed = path.exists();
        let message = if existed {
            format!("SQLite database found at {}", path.display())
        } else {
            format!(
                "SQLite database will be created at {} on first use",
                path.display()
            )
        };
        return HealthCheck {
            name: "Database configuration".to_string(),
            passed: true,
            message,
            critical: existed,
        };
    }

    // A type or an ssl_mode this build does not understand is a failed check,
    // not a reason to fall back to a default: "the database is unreachable" and
    // "I read your config wrong" are different problems with different fixes.
    let database = match core_database(&config.database, config.database.name.clone()) {
        Ok(database) => database,
        Err(e) => {
            return HealthCheck {
                name: "Database configuration".to_string(),
                passed: false,
                message: format!("{e}"),
                critical: false,
            };
        }
    };
    let rt = match crate::runtime::block_on_runtime(None) {
        Ok(rt) => rt,
        Err(e) => {
            return HealthCheck {
                name: "Database configuration".to_string(),
                passed: false,
                message: format!("failed to start runtime: {e}"),
                critical: false,
            };
        }
    };

    let db_type = database.r#type;
    let result = rt.block_on(async {
        let db = ferris_db::create_pool(&database)
            .await
            .map_err(|e| anyhow::anyhow!("{e}"))?;
        db.health_check().await.map_err(|e| anyhow::anyhow!("{e}"))
    });

    match result {
        Ok(()) => HealthCheck {
            name: "Database configuration".to_string(),
            passed: true,
            message: format!(
                "reachable {db_type:?} at {}:{}",
                config.database.host, config.database.port
            ),
            critical: true,
        },
        Err(e) => HealthCheck {
            name: "Database configuration".to_string(),
            passed: false,
            message: format!(
                "cannot reach {db_type:?} at {}:{}: {e}",
                config.database.host, config.database.port
            ),
            critical: false,
        },
    }
}

/// Whether SQLite is configured with the worker and scheduler in a shape that
/// can stall the API.
///
/// SQLite serializes writers at the file level: a worker or scheduler writing
/// through a second pool makes every API write wait on the file lock (the
/// five-second `INSERT INTO job_workers` stalls in the audit). The server hands
/// one pool to the API, the worker and the scheduler, so this check reports the
/// pool's effective size (which the driver may clamp below
/// `database.max_connections`) and flags the remaining misconfiguration: a
/// `max_connections` the driver reduces, or a second `ferris` process pointed at
/// the same file. It is a warning, not a boot failure: a small dev install is
/// still usable, only slower.
pub(super) fn check_sqlite_single_writer(config: &CliConfig) -> HealthCheck {
    const NAME: &str = "SQLite single writer";

    let sqlite = config.database.r#type.eq_ignore_ascii_case("sqlite")
        || config.database.r#type.eq_ignore_ascii_case("sqlite3");
    if !sqlite {
        return HealthCheck {
            name: NAME.to_string(),
            passed: true,
            message: format!(
                "not applicable: {} keeps its configured pool size",
                config.database.r#type
            ),
            critical: false,
        };
    }

    let roles = &config.server.roles;
    let all = roles.iter().any(|role| role.eq_ignore_ascii_case("all"));
    let worker = all || roles.iter().any(|role| role.eq_ignore_ascii_case("worker"));
    let scheduler = all
        || roles
            .iter()
            .any(|role| role.eq_ignore_ascii_case("scheduler"));
    let configured = config.database.max_connections.max(1);
    // The driver, not this check, decides the real size (the pool module may
    // clamp SQLite). `check_database` already reports an unparseable type, so
    // fall back to the configured value instead of failing this check twice.
    let effective =
        crate::commands::db_map::core_database(&config.database, config.database.name.clone())
            .map_or(configured, |database| {
                ferris_db::effective_max_connections(&database).max(1)
            });
    // `serve` clamps its desired minimum to the pool's real ceiling; reporting
    // both numbers is what makes the old `min_connections=5` regression
    // visible instead of hiding behind a green single-writer line.
    let server_min = SERVER_MIN_CONNECTIONS.min(effective);
    let budget = format!(
        "server minimum {SERVER_MIN_CONNECTIONS} clamped to {server_min} \
         (effective pool {effective}, configured {configured})"
    );

    if !(worker && scheduler) {
        return HealthCheck {
            name: NAME.to_string(),
            passed: true,
            message: format!(
                "SQLite pool: {effective} connection(s); {budget}; \
                 no worker+scheduler pair runs in this process"
            ),
            critical: false,
        };
    }

    if configured > effective {
        return HealthCheck {
            name: NAME.to_string(),
            passed: false,
            message: format!(
                "worker and scheduler share a SQLite database, but \
                 database.max_connections={configured} exceeds the pool's effective size of \
                 {effective}; the driver clamps the value at runtime ({budget}). Keep worker \
                 and scheduler in the same `ferris serve` process (they share its pool) and \
                 never start a second process against the same file. Use PostgreSQL to run \
                 the worker or scheduler separately."
            ),
            critical: false,
        };
    }

    HealthCheck {
        name: NAME.to_string(),
        passed: true,
        message: format!(
            "SQLite pool: {effective} connection(s); {budget}; worker and scheduler share the \
             API pool, so do not run a second `ferris` process against the same SQLite file \
             (SQLite still serializes writers at the file level)"
        ),
        critical: false,
    }
}

/// Whether anything in this config needs Redis. Only `realtime` does: the job
/// queue and the scheduler fall back to the durable `jobs` table when no Redis
/// is reachable (R-FW-1a), so `jobs.enabled` alone is not a hard requirement.
pub(super) fn redis_required(config: &CliConfig) -> bool {
    config.realtime.enabled
}

/// Report `Secret` values that predate encryption.
///
/// A field declared `Password` used to be hashed on write, so an existing
/// installation has Argon2 strings in `client_secret`, `webhook_secret`, … Those
/// cannot be decrypted; the operator has to re-enter them. This check is the
/// only place that says so without waiting for the integration to fail, and it
/// is deliberately **not** critical: an install that never used an integration
/// has nothing to fix.
pub(super) fn check_secret_fields(config: &CliConfig) -> HealthCheck {
    const NAME: &str = "Secret fields";

    if let Err(error) = ferris_core::secret::keyring_from_config(&config.secrets) {
        return HealthCheck {
            name: NAME.to_string(),
            passed: false,
            message: format!("[secrets] key is unusable: {error}"),
            critical: false,
        };
    }

    use crate::commands::db_map::core_database;
    let database = match core_database(&config.database, config.database.name.clone()) {
        Ok(database) => database,
        Err(e) => {
            return HealthCheck {
                name: NAME.to_string(),
                passed: true,
                message: format!("skipped: database configuration is invalid ({e})"),
                critical: false,
            };
        }
    };
    let Ok(rt) = crate::runtime::block_on_runtime(None) else {
        return HealthCheck {
            name: NAME.to_string(),
            passed: true,
            message: "skipped: no async runtime".to_string(),
            critical: false,
        };
    };

    ferris_server::catalog::register_compiled_doctype_catalog();
    let mut user = ferris_core::User::system_user("doctor".to_string(), "Doctor".to_string());
    user.roles = vec!["System Manager".to_string()];

    let report = rt.block_on(async move {
        let db = ferris_db::create_pool(&database).await?;
        let engine = ferris_document::DocumentEngine::new(db);
        let mut stale: Vec<String> = Vec::new();
        for meta in ferris_schema::list_doctypes_metas() {
            let secret_fields: Vec<&str> = meta
                .fields
                .iter()
                .filter(|field| field.fieldtype == "Secret")
                .map(|field| field.fieldname.as_str())
                .collect();
            if secret_fields.is_empty() {
                continue;
            }
            // No metadata in the context on purpose: this is a maintenance scan
            // of the *stored* blob, and a redacted read would hand back the mask.
            let ctx = ferris_document::EngineContext::new(meta.name.clone(), "").with_user(&user);
            let query = ferris_document::ListQuery {
                limit: Some(10_000),
                ..Default::default()
            };
            let Ok((rows, _total)) = engine.list(&ctx, &query).await else {
                continue;
            };
            for field in secret_fields {
                let count = rows
                    .iter()
                    .filter(|row| {
                        row.get(field)
                            .and_then(ferris_core::Value::as_str)
                            .is_some_and(|value| {
                                !value.is_empty() && !ferris_core::secret::is_secret_envelope(value)
                            })
                    })
                    .count();
                if count > 0 {
                    stale.push(format!("{}.{field} ({count} row(s))", meta.name));
                }
            }
        }
        Ok::<Vec<String>, ferris_core::Error>(stale)
    });

    match report {
        Ok(stale) if stale.is_empty() => HealthCheck {
            name: NAME.to_string(),
            passed: true,
            message: "every stored secret is encrypted".to_string(),
            critical: false,
        },
        Ok(stale) => HealthCheck {
            name: NAME.to_string(),
            passed: false,
            message: format!(
                "pre-encryption secret value(s) need the value re-entered in the Desk: {}",
                stale.join(", ")
            ),
            critical: false,
        },
        Err(e) => HealthCheck {
            name: NAME.to_string(),
            passed: true,
            message: format!("skipped: {e}"),
            critical: false,
        },
    }
}

pub(super) fn check_redis(config: &CliConfig) -> HealthCheck {
    let url = config.redis.url.trim();

    if !redis_required(config) {
        return HealthCheck {
            name: "Redis".to_string(),
            passed: true,
            message: "not required: realtime is disabled".to_string(),
            critical: false,
        };
    }

    if url.is_empty() {
        return HealthCheck {
            name: "Redis".to_string(),
            passed: false,
            message: "realtime is enabled but redis.url is empty".to_string(),
            critical: false,
        };
    }

    let client = match redis::Client::open(url) {
        Ok(client) => client,
        Err(e) => {
            return HealthCheck {
                name: "Redis".to_string(),
                passed: false,
                message: format!("cannot parse {url}: {e}"),
                critical: false,
            };
        }
    };
    let mut conn = match client.get_connection() {
        Ok(conn) => conn,
        Err(e) => {
            return HealthCheck {
                name: "Redis".to_string(),
                passed: false,
                message: format!("cannot connect to {url}: {e}"),
                critical: false,
            };
        }
    };
    match redis::cmd("PING").query::<String>(&mut conn) {
        Ok(pong) => HealthCheck {
            name: "Redis".to_string(),
            passed: true,
            message: format!("PING -> {pong} at {url}"),
            critical: false,
        },
        Err(e) => HealthCheck {
            name: "Redis".to_string(),
            passed: false,
            message: format!("PING failed: {e}"),
            critical: false,
        },
    }
}

/// The component target this app will build for, when `cwd` is an app.
///
/// A bench root, a site and an uninitialised directory have no component of
/// their own: there the check stays the generic "some WASM target is
/// installed". Inside an app the resolved triple is the contract (`ferris dev`
/// and `ferris build` pass it to `cargo build --target`), so a missing target
/// is a critical failure: the build would fail, not fall back.
fn app_component_target(cwd: &Path, bench_root: &Path) -> Option<String> {
    if cwd == bench_root
        || is_site_dir(cwd)
        || !cwd.join("Cargo.toml").is_file()
        || !cwd.join("src").is_dir()
    {
        return None;
    }
    // The package name only selects the artifact to probe; when it cannot be
    // read the declaration (or the default) still resolves the triple.
    let package = crate::commands::build::package_name(cwd).unwrap_or_default();
    Some(crate::wasm_target::resolve_component_target(
        cwd,
        &crate::commands::dev::target_dir(cwd),
        &package,
    ))
}

pub(super) fn check_wasm_target(cwd: &Path, bench_root: &Path) -> HealthCheck {
    let expected = app_component_target(cwd, bench_root);
    let Ok(out) = Command::new("rustup")
        .args(["target", "list", "--installed"])
        .output()
    else {
        return HealthCheck {
            name: "WASM target".to_string(),
            passed: false,
            message: "rustup not found; install Rust via rustup for WASM component builds"
                .to_string(),
            critical: expected.is_some(),
        };
    };
    if !out.status.success() {
        return HealthCheck {
            name: "WASM target".to_string(),
            passed: false,
            message: "rustup target list failed".to_string(),
            critical: expected.is_some(),
        };
    }
    let installed = String::from_utf8_lossy(&out.stdout).to_string();

    // An app has one target that matters: the one its build resolves. Saying
    // "some target is installed" while the app needs another is the bug this
    // check exists to catch.
    if let Some(expected) = expected {
        return if installed.lines().any(|line| line.trim() == expected) {
            HealthCheck {
                name: "WASM target".to_string(),
                passed: true,
                message: format!("app component target installed ({expected})"),
                critical: true,
            }
        } else {
            HealthCheck {
                name: "WASM target".to_string(),
                passed: false,
                message: format!(
                    "the app builds for {expected}, which is not installed; \
                     run `rustup target add {expected}`"
                ),
                critical: true,
            }
        };
    }

    // Which target is installed is worth saying: the message used to claim
    // `wasm32-wasip2` whatever matched, and `wasm32-unknown-unknown` is a
    // different target with a different loader. `wasm32-wasip3` comes first
    // because it is what `ferris new` scaffolds.
    let found = [
        "wasm32-wasip3",
        "wasm32-wasip2",
        "wasm32-wasip1",
        "wasm32-unknown-unknown",
    ]
    .iter()
    .find(|t| installed.lines().any(|line| line.trim() == **t));
    HealthCheck {
        name: "WASM target".to_string(),
        passed: found.is_some(),
        message: match found {
            Some(target) => format!("WASM target installed ({target})"),
            None => "no WASM target installed; run `rustup target add wasm32-wasip3`".to_string(),
        },
        critical: false,
    }
}

/// Process-isolated apps: `ferris-appd` resolution and writable `cgroup_root`.
pub(super) fn check_process_apps(config: &CliConfig) -> HealthCheck {
    const NAME: &str = "Process-isolated apps";

    // Process isolation is automatic: every app whose descriptor or world
    // declares handlers runs in `ferris-appd`. `[wasm.apps]` only carries
    // supervisor overrides, so the binary must resolve regardless of whether
    // the operator wrote one.
    let configured: Vec<(&str, &crate::config::AppRuntimeConfig)> = config
        .wasm
        .apps
        .iter()
        .map(|(name, cfg)| (name.as_str(), cfg))
        .collect();
    let names: Vec<&str> = configured.iter().map(|(name, _)| *name).collect();

    let (appd_display, appd_ok) = if let Some(path) = std::env::var_os("FERRIS_APPD_BIN") {
        let path = PathBuf::from(path);
        (path.display().to_string(), path.is_file())
    } else {
        match std::env::current_exe() {
            Ok(current) => {
                let sibling = current.with_file_name("ferris-appd");
                (sibling.display().to_string(), sibling.is_file())
            }
            Err(_) => ("<unresolved>".to_string(), false),
        }
    };

    let mut bad_cgroups: Vec<String> = Vec::new();
    for (name, cfg) in &configured {
        if let Some(root) = &cfg.cgroup_root {
            let path = Path::new(root);
            let writable = std::fs::metadata(path)
                .ok()
                .map(|meta| {
                    meta.is_dir()
                        && !meta.permissions().readonly()
                        && std::fs::OpenOptions::new().read(true).open(path).is_ok()
                })
                .unwrap_or(false);
            if !writable {
                bad_cgroups.push(format!("{name}={root}"));
            }
        }
    }

    let passed = appd_ok && bad_cgroups.is_empty();
    let critical = !appd_ok;

    let mut parts = Vec::new();
    if names.is_empty() {
        parts.push("apps: auto-detected from handlers; no overrides".to_string());
    } else {
        parts.push(format!(
            "apps: auto-detected from handlers; overrides: {}",
            names.join(", ")
        ));
    }
    parts.push(format!(
        "ferris-appd: {} ({})",
        if appd_ok { "resolved" } else { "MISSING" },
        appd_display
    ));
    if bad_cgroups.is_empty() {
        parts.push("cgroup_root: ok".to_string());
    } else {
        parts.push(format!(
            "cgroup_root not writable: {}",
            bad_cgroups.join(", ")
        ));
    }

    HealthCheck {
        name: NAME.to_string(),
        passed,
        message: parts.join("; "),
        critical,
    }
}

pub(super) fn check_version_log(config: &CliConfig) -> HealthCheck {
    const NAME: &str = "Version log";

    use crate::commands::db_map::core_database;

    let database = match core_database(&config.database, config.database.name.clone()) {
        Ok(database) => database,
        Err(e) => {
            return HealthCheck {
                name: NAME.to_string(),
                passed: true,
                message: format!("skipped: database configuration is invalid ({e})"),
                critical: false,
            };
        }
    };

    let Ok(rt) = crate::runtime::block_on_runtime(None) else {
        return HealthCheck {
            name: NAME.to_string(),
            passed: true,
            message: "skipped: no async runtime".to_string(),
            critical: false,
        };
    };

    let report = rt.block_on(async move {
        let db = ferris_db::create_pool(&database)
            .await
            .map_err(|e| anyhow::anyhow!("{e}"))?;
        let row = db
            .fetch_one(&ferris_db::Stmt::raw(
                "SELECT COUNT(*) AS n FROM tab_version",
            ))
            .await;
        match row {
            Ok(row) => {
                let n = row.i64("n").unwrap_or(0).max(0) as u64;
                Ok(Some(n))
            }
            Err(e) => {
                let msg = e.to_string().to_lowercase();
                if msg.contains("tab_version")
                    && (msg.contains("exist")
                        || msg.contains("such table")
                        || msg.contains("undefined")
                        || msg.contains("no such"))
                {
                    Ok(None)
                } else {
                    Err(anyhow::anyhow!("{e}"))
                }
            }
        }
    });

    match report {
        Err(e) => HealthCheck {
            name: NAME.to_string(),
            passed: true,
            message: format!("skipped: {e}"),
            critical: false,
        },
        Ok(None) => HealthCheck {
            name: NAME.to_string(),
            passed: true,
            message: "no version log yet".to_string(),
            critical: false,
        },
        Ok(Some(n)) => {
            if config.retention.version_days == 0 && n > 1_000_000 {
                HealthCheck {
                    name: NAME.to_string(),
                    passed: false,
                    critical: false,
                    message: format!(
                        "version log has {n} rows with no retention configured; activate \
                         [retention] version_days or track_changes=false on high-frequency \
                         DocTypes"
                    ),
                }
            } else {
                HealthCheck {
                    name: NAME.to_string(),
                    passed: true,
                    critical: false,
                    message: format!(
                        "{n} version row(s); retention {} day(s)",
                        config.retention.version_days
                    ),
                }
            }
        }
    }
}
