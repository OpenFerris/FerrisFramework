use super::artifact::{artifact_covers_sources, artifact_is_current, newest_source_mtime};
use super::project::{
    app_core_wasm_path, app_core_wasm_path_in, dev_worlds_root, resolve_wasm_target, target_dir,
    target_dir_from,
};
use super::watch::{DEBOUNCE, drain_pending, recv_change, should_rebuild, watch_and_reload};
use notify::Event;
use notify::EventKind;
use notify::event::{ModifyKind, RemoveKind};
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::mpsc;
use std::thread;
use std::time::{Duration, Instant};

fn write(path: &str) -> Event {
    Event::new(EventKind::Modify(ModifyKind::Any)).add_path(PathBuf::from(path))
}

/// Upper bound for anything the watch loop has to reach, so a regression
/// fails the test instead of hanging the suite.
const TIMEOUT: Duration = Duration::from_secs(10);

/// `ferris dev` keeps runtime worlds separate from the source `world/`: a
/// standalone app uses `[apps] wasm_dir`, while a bench app whose catalogue
/// directory is the source app itself uses `<bench>/plugins/`.
#[test]
fn dev_worlds_root_never_collides_with_the_source_app() {
    let standalone_apps = ferris_core::AppsConfig {
        wasm_dir: PathBuf::from("/srv/app/plugins"),
        ..ferris_core::AppsConfig::default()
    };
    assert_eq!(
        dev_worlds_root(
            Path::new("/srv/app"),
            Path::new("/srv/app"),
            "app",
            &standalone_apps
        ),
        Path::new("/srv/app/plugins")
    );

    let bench_apps = ferris_core::AppsConfig {
        wasm_dir: PathBuf::from("/srv/bench/apps"),
        ..ferris_core::AppsConfig::default()
    };
    assert_eq!(
        dev_worlds_root(
            Path::new("/srv/bench/apps/app"),
            Path::new("/srv/bench"),
            "app",
            &bench_apps
        ),
        Path::new("/srv/bench/plugins")
    );
}

#[test]
fn rebuilds_on_source_edits_in_watched_roots() {
    for path in [
        "src/lib.rs",
        "src/desk/page.rs",
        "wit/ferris.wit",
        "Cargo.toml",
        "Cargo.lock",
        "README.md",
    ] {
        assert!(
            should_rebuild(&write(path)),
            "{path} should trigger a rebuild"
        );
    }
}

/// The app's durable metadata lives under `world/` and is re-applied on a
/// reload: a doctype, locale, hook, permission or manifest edit must not wait
/// for a manual restart.
#[test]
fn rebuilds_on_world_metadata_edits() {
    for path in [
        "world/doctypes/Task.json",
        "world/fixtures/task.json",
        "world/locales/en.toml",
        "world/reports/sales.json",
        "world/print_formats/invoice.json",
        "world/server_scripts/validate.json",
        "world/client_scripts/report.json",
        "world/actions/open.json",
        "world/customizations/Task.json",
        "world/hooks.json",
        "world/docperm.toml",
        "world/grants.toml",
        "world/plugin.toml",
    ] {
        assert!(
            should_rebuild(&write(path)),
            "{path} should trigger a rebuild"
        );
    }
}

#[test]
fn ignores_files_that_cannot_change_the_app() {
    // Editor scratch files and build output live under the same roots.
    for path in [
        "src/.#lib.rs",
        "src/#lib.rs#",
        "src/lib.rs~",
        "src/lib.rs.swp",
        "src/~lib.rs",
        "src/style.css",
    ] {
        assert!(
            !should_rebuild(&write(path)),
            "{path} should not trigger a rebuild"
        );
    }
    assert!(!should_rebuild(&Event::new(EventKind::Access(
        notify::event::AccessKind::Read
    ))));
    assert!(!should_rebuild(&Event::new(EventKind::Other)));
}

#[test]
fn accepts_creating_and_removing_sources() {
    assert!(should_rebuild(
        &Event::new(EventKind::Create(notify::event::CreateKind::File))
            .add_path(PathBuf::from("src/new.rs"))
    ));
    assert!(should_rebuild(
        &Event::new(EventKind::Remove(RemoveKind::File)).add_path(PathBuf::from("src/gone.rs"))
    ));
}

#[test]
fn a_save_burst_collapses_into_one_rebuild() {
    let (tx, rx) = mpsc::channel();
    // One editor save: write, then a metadata touch.
    tx.send(write("src/lib.rs")).unwrap();
    tx.send(write("src/lib.rs")).unwrap();

    let event = recv_change(&rx).expect("a change is pending");
    assert!(event.paths.iter().any(|p| p.ends_with("src/lib.rs")));

    // Nothing extra is left over, so the loop cannot rebuild twice.
    drain_pending(&rx);
    assert!(
        rx.try_recv().is_err(),
        "burst must not schedule a second build"
    );
}

#[test]
fn edits_landed_during_a_build_do_not_schedule_a_second_rebuild() {
    let (tx, rx) = mpsc::channel();
    // The fake rebuild parks until the test releases it, so the events below
    // provably land while a build is still in flight.
    let (started_tx, started_rx) = mpsc::channel();
    let (done_tx, done_rx) = mpsc::channel();
    let rebuilds = Arc::new(AtomicUsize::new(0));
    let edits = Arc::new(AtomicUsize::new(0));

    let worker = {
        let (rebuilds, edits) = (rebuilds.clone(), edits.clone());
        thread::spawn(move || {
            watch_and_reload(
                &rx,
                |_| {
                    edits.fetch_add(1, Ordering::SeqCst);
                },
                || {
                    // Only the first build parks; later ones run straight
                    // through so the loop can reach the channel close.
                    let build = rebuilds.fetch_add(1, Ordering::SeqCst);
                    if build == 0 {
                        started_tx.send(()).unwrap();
                        done_rx.recv_timeout(TIMEOUT).unwrap();
                    }
                },
                // The artifact is up to date, so those edits are in it.
                || true,
            )
        })
    };

    tx.send(write("src/lib.rs")).unwrap();
    started_rx
        .recv_timeout(TIMEOUT)
        .expect("the first save starts a build");

    // Three saves while that build is still running: the artifact check says
    // the build already contains them, so no second build is scheduled.
    tx.send(write("src/desk/page.rs")).unwrap();
    tx.send(write("src/lib.rs")).unwrap();
    tx.send(write("src/lib.rs")).unwrap();
    done_tx.send(()).unwrap();
    drop(tx); // close the channel so the loop can return

    worker.join().unwrap();
    assert_eq!(
        rebuilds.load(Ordering::SeqCst),
        1,
        "edits that landed during a rebuild must not trigger another build"
    );
    assert_eq!(edits.load(Ordering::SeqCst), 1);
}

#[test]
fn an_edit_the_build_missed_is_rebuilt_once() {
    let (tx, rx) = mpsc::channel();
    let (started_tx, started_rx) = mpsc::channel();
    let (done_tx, done_rx) = mpsc::channel();
    let rebuilds = Arc::new(AtomicUsize::new(0));

    let worker = {
        let rebuilds = rebuilds.clone();
        thread::spawn(move || {
            watch_and_reload(
                &rx,
                |_| {},
                || {
                    let build = rebuilds.fetch_add(1, Ordering::SeqCst);
                    if build == 0 {
                        started_tx.send(()).unwrap();
                        done_rx.recv_timeout(TIMEOUT).unwrap();
                    }
                },
                // This rebuild read the files before the saves below landed, and
                // so does the catch-up build: cargo never rewrites the artifact.
                // The loop must still stop at one extra build.
                || false,
            )
        })
    };

    tx.send(write("src/lib.rs")).unwrap();
    started_rx
        .recv_timeout(TIMEOUT)
        .expect("the first save starts a build");
    tx.send(write("src/desk/page.rs")).unwrap();
    tx.send(write("src/lib.rs")).unwrap();
    done_tx.send(()).unwrap();

    wait_for(
        || rebuilds.load(Ordering::SeqCst) == 2,
        "the catch-up build for the edit the first one missed",
    );
    // Anything more than one extra build here is the loop this rule exists
    // to prevent.
    thread::sleep(DEBOUNCE * 2);
    assert_eq!(
        rebuilds.load(Ordering::SeqCst),
        2,
        "an edit newer than the artifact must be rebuilt, once"
    );

    drop(tx);
    worker.join().unwrap();
}

#[test]
fn a_change_after_a_rebuild_settles_gets_its_own_rebuild() {
    let (tx, rx) = mpsc::channel();
    let rebuilds = Arc::new(AtomicUsize::new(0));
    let worker = {
        let rebuilds = rebuilds.clone();
        thread::spawn(move || {
            watch_and_reload(
                &rx,
                |_| {},
                || {
                    rebuilds.fetch_add(1, Ordering::SeqCst);
                },
                || true,
            );
        })
    };

    tx.send(write("src/lib.rs")).unwrap();
    wait_for(|| rebuilds.load(Ordering::SeqCst) == 1, "the first rebuild");
    // The loop drains, then parks in `recv_change` for `DEBOUNCE`. Once
    // that has elapsed the next edit is genuinely new, not an in-flight one.
    thread::sleep(DEBOUNCE * 3);
    tx.send(write("src/lib.rs")).unwrap();
    wait_for(
        || rebuilds.load(Ordering::SeqCst) == 2,
        "the second rebuild",
    );

    drop(tx);
    worker.join().unwrap();
    assert_eq!(rebuilds.load(Ordering::SeqCst), 2);
}

/// Fail instead of hanging when the watch loop never gets where we expect.
fn wait_for(cond: impl Fn() -> bool, what: &str) {
    let deadline = Instant::now() + TIMEOUT;
    while !cond() {
        assert!(Instant::now() < deadline, "timed out waiting for {what}");
        thread::sleep(Duration::from_millis(5));
    }
}

#[test]
fn a_burst_that_settles_returns_promptly() {
    let (tx, rx) = mpsc::channel();
    let started = Instant::now();
    tx.send(write("src/lib.rs")).unwrap();
    assert!(recv_change(&rx).is_some());
    // Debouncing waits for the burst to go quiet, not for a fixed timeout.
    assert!(started.elapsed() < DEBOUNCE * 10);
}

#[test]
fn an_artifact_older_than_a_source_is_not_current() {
    let now = std::time::SystemTime::now();
    let earlier = now - Duration::from_secs(1);
    let later = now + Duration::from_secs(1);

    assert!(
        artifact_covers_sources(later, Some(now)),
        "a fresh artifact is current"
    );
    assert!(
        !artifact_covers_sources(earlier, Some(now)),
        "a source newer than the artifact is not"
    );
    // Coarse filesystem timestamps: equal mtimes are not evidence.
    assert!(artifact_covers_sources(now, Some(now)));
    assert!(artifact_covers_sources(earlier, None), "no sources at all");
}

#[test]
fn the_component_lands_where_the_watcher_looks_for_it() {
    let path = app_core_wasm_path_in(
        Path::new("/srv/app/target"),
        "wasm32-wasip3",
        "my-app",
        "dev",
    );
    assert!(
        path.ends_with("target/wasm32-wasip3/debug/my_app.wasm"),
        "{path:?}"
    );
    let legacy = app_core_wasm_path_in(
        Path::new("/srv/app/target"),
        "wasm32-wasip2",
        "my-app",
        "dev",
    );
    assert!(
        legacy.ends_with("target/wasm32-wasip2/debug/my_app.wasm"),
        "a legacy app keeps its wasip2 path: {legacy:?}"
    );
}

/// `CARGO_TARGET_DIR` is how a bench (or CI) shares one build cache. Cargo
/// resolves a relative value against the directory it runs in, which for
/// `ferris dev` is the app directory; an absolute value is used as given.
#[test]
fn cargo_target_dir_overrides_the_project_target() {
    let project = Path::new("/srv/app");

    assert_eq!(
        target_dir_from(project, Some(std::ffi::OsString::from("/srv/cache"))),
        PathBuf::from("/srv/cache")
    );
    assert_eq!(
        target_dir_from(project, Some(std::ffi::OsString::from("build-cache"))),
        PathBuf::from("/srv/app/build-cache")
    );
    assert_eq!(
        target_dir_from(project, None),
        PathBuf::from("/srv/app/target")
    );
    assert_eq!(
        target_dir_from(project, Some(std::ffi::OsString::new())),
        PathBuf::from("/srv/app/target"),
        "an empty variable means unset"
    );

    let path = app_core_wasm_path_in(Path::new("/srv/cache"), "wasm32-wasip3", "my-app", "dev");
    assert!(
        path.ends_with("wasm32-wasip3/debug/my_app.wasm"),
        "{path:?}"
    );
}

#[test]
fn a_built_artifact_covers_every_source_it_was_built_from() {
    let dir = scratch_dir("artifact-covers");
    // The target dir is shared, so a fixed name would inherit a stale artifact.
    let package = format!("scratch-covers-{}", std::process::id());
    std::fs::create_dir_all(dir.join("src/desk")).unwrap();
    std::fs::create_dir_all(dir.join("wit")).unwrap();
    std::fs::write(dir.join("src/lib.rs"), "// a").unwrap();
    std::fs::write(dir.join("src/desk/page.rs"), "// b").unwrap();
    std::fs::write(dir.join("wit/extra.wit"), "package ferris:app;").unwrap();
    std::fs::write(dir.join("Cargo.toml"), "[package]").unwrap();

    // Sources only, no artifact yet: nothing to compare, let the rebuild speak.
    assert!(artifact_is_current(&dir, &package));
    std::fs::create_dir_all(target_dir(&dir).join("wasm32-wasip3/debug")).unwrap();
    let wasm = app_core_wasm_path(&dir, "wasm32-wasip3", &package, "dev");
    std::fs::write(&wasm, b"\0asm\x0d\x00\x01\x00").unwrap();

    assert!(
        artifact_is_current(&dir, &package),
        "an artifact written after the sources covers them"
    );
    assert!(newest_source_mtime(&dir).is_some());
    // A package name is normalized the same way in both places.
    assert!(
        artifact_is_current(&dir, &format!("{package}-unused")),
        "unused name must not panic"
    );
    let _ = std::fs::remove_file(&wasm);
    std::fs::remove_dir_all(&dir).unwrap();
}

/// A new app declares `wasm32-wasip3`; one that declares nothing and has no
/// artifact yet gets the default.
#[test]
fn an_undeclared_app_without_artifacts_resolves_to_wasip3() {
    let dir = scratch_dir("default-target");
    let package = format!("scratch-default-{}", std::process::id());
    assert_eq!(resolve_wasm_target(&dir, &package), "wasm32-wasip3");
}

/// The compatibility rule: an app that still declares `wasm32-wasip2` must
/// keep building there after the CLI default moved.
#[test]
fn an_app_that_declares_wasip2_resolves_to_wasip2() {
    let dir = scratch_dir("declared-wasip2");
    std::fs::create_dir_all(dir.join(".cargo")).unwrap();
    std::fs::write(
        dir.join(".cargo/config.toml"),
        "[build]\ntarget = \"wasm32-wasip2\"\n",
    )
    .unwrap();
    assert_eq!(resolve_wasm_target(&dir, "scratch"), "wasm32-wasip2");
    std::fs::remove_dir_all(&dir).unwrap();
}

/// An app with no declaration but an existing wasip2 build stays where its
/// artifact already is, instead of being silently rebuilt for another triple.
#[test]
fn an_undeclared_app_with_a_wasip2_artifact_stays_on_wasip2() {
    let dir = scratch_dir("artifact-wasip2");
    // The shared target dir keeps artifacts across tests, so the package name
    // is unique: a leftover `scratch` from an earlier run would otherwise make
    // the wasip3 candidate look present.
    let package = format!("scratch-wasip2-{}", std::process::id());
    std::fs::create_dir_all(&dir).unwrap();
    let wasm = app_core_wasm_path(&dir, "wasm32-wasip2", &package, "dev");
    std::fs::create_dir_all(wasm.parent().unwrap()).unwrap();
    std::fs::write(&wasm, b"\0asm").unwrap();
    assert_eq!(resolve_wasm_target(&dir, &package), "wasm32-wasip2");
    let _ = std::fs::remove_file(&wasm);
    std::fs::remove_dir_all(&dir).unwrap();
}

/// A directory of this test's own, so parallel tests cannot collide.
fn scratch_dir(label: &str) -> PathBuf {
    let dir = std::env::temp_dir().join(format!("ferris-dev-{label}-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    dir
}
