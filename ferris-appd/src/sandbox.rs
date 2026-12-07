//! Optional OS sandbox around the app process.
//!
//! The wasm sandbox already isolates the guest's memory and syscalls. This layer
//! contains a **native** escape (a wasmtime bug, a granted `process` program)
//! by running the worker under bubblewrap when the operator enables it:
//! read-only system paths, only the app's `/world` writable, a private `/proc`
//! and `/dev`, and no network namespace.
//!
//! `Sandbox::None` is the default; the host still gets `nice`/cgroup priority.
//! `Sandbox::bubblewrap` is a pure command builder: a host without `bwrap`
//! fails at spawn with a clear error rather than silently running unsandboxed.

use std::path::PathBuf;
use std::process::Command;

/// How to launch the worker.
#[derive(Debug, Clone, Default)]
pub enum Sandbox {
    /// No extra OS sandbox (the wasm sandbox is still in force).
    #[default]
    None,
    /// Wrap the worker in `bwrap`.
    Bubblewrap {
        /// The app's world, mounted read-write at `/world`.
        world: PathBuf,
        /// Extra read-only paths (defaults cover the dynamic loader and CA
        /// bundle on a Debian/Ubuntu host).
        ro_binds: Vec<PathBuf>,
        /// Whether the app keeps an isolated network namespace. The host RPC
        /// socket is a Unix socket, so the default is `true` (no network).
        unshare_net: bool,
    },
}

impl Sandbox {
    /// Wrap `program` according to this policy.
    ///
    /// # Errors
    ///
    /// The original command has no program (it cannot happen for a command the
    /// supervisor built).
    pub fn wrap(
        &self,
        program: Command,
        extra_ro_binds: &[PathBuf],
        rw_binds: &[PathBuf],
    ) -> std::io::Result<Command> {
        match self {
            Self::None => Ok(program),
            Self::Bubblewrap {
                world,
                ro_binds,
                unshare_net,
            } => {
                let mut command = Command::new("bwrap");
                let mut binds = if ro_binds.is_empty() {
                    default_ro_binds()
                } else {
                    ro_binds.clone()
                };
                binds.extend(extra_ro_binds.iter().cloned());
                binds.sort();
                binds.dedup();
                for path in binds {
                    if path.exists() {
                        command.arg("--ro-bind").arg(&path).arg(&path);
                    }
                }
                for path in rw_binds {
                    if path.exists() {
                        command.arg("--bind").arg(path).arg(path);
                    }
                }
                command
                    .arg("--dev")
                    .arg("/dev")
                    .arg("--proc")
                    .arg("/proc")
                    .arg("--bind")
                    .arg(world)
                    .arg("/world");
                if *unshare_net {
                    command.arg("--unshare-net");
                }
                command
                    .arg("--die-with-parent")
                    .arg("--")
                    .arg(program.get_program())
                    .args(program.get_args());
                Ok(command)
            }
        }
    }
}

fn default_ro_binds() -> Vec<PathBuf> {
    [
        "/usr",
        "/lib",
        "/lib64",
        "/bin",
        "/etc/ssl",
        "/etc/resolv.conf",
    ]
    .into_iter()
    .map(PathBuf::from)
    .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn bubblewrap_wraps_the_program_with_a_world_and_a_private_proc() {
        let sandbox = Sandbox::Bubblewrap {
            world: PathBuf::from("/srv/ferris/plugins/probe"),
            ro_binds: vec![PathBuf::from("/usr")],
            unshare_net: true,
        };
        let command = sandbox
            .wrap(Command::new("ferris-appd"), &[], &[])
            .expect("wrap");
        assert_eq!(command.get_program(), "bwrap");
        let args: Vec<_> = command
            .get_args()
            .map(|arg| arg.to_string_lossy().into_owned())
            .collect();
        assert!(args.iter().any(|arg| arg == "--bind"));
        assert!(args.iter().any(|arg| arg == "/srv/ferris/plugins/probe"));
        assert!(args.iter().any(|arg| arg == "--unshare-net"));
        assert!(args.iter().any(|arg| arg == "ferris-appd"));
    }
}
