//! cgroup v2 controls for one app process.
//!
//! The supervisor creates a cgroup under the operator-provided root and puts
//! the worker there. The host keeps a higher `cpu.weight` (or a lower nice), so
//! the kernel prefers the host under contention; the app gets a hard
//! `memory.max`/`pids.max`/`cpu.max` when the operator configures them.
//!
//! A deployment without a writable cgroup hierarchy (a rootless container, a
//! non-Linux host) uses [`Cgroup::none`] and falls back to `nice`; the code
//! path is the same, the limits are simply absent.

use std::path::{Path, PathBuf};

use anyhow::{Context, Result};

/// Resource limits written into the app's cgroup. `None` leaves the controller
/// default (usually "max"); the host still has its own priority.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CgroupLimits {
    /// `cpu.weight` (1..=10000). Lower than the host's weight.
    pub cpu_weight: u32,
    /// `cpu.max` in the kernel's `"<quota> <period>"` form, e.g. `"50000 100000"`.
    pub cpu_max: Option<String>,
    /// `memory.max` in bytes, or `"max"`.
    pub memory_max: Option<String>,
    /// `pids.max`, or `"max"`.
    pub pids_max: Option<String>,
}

impl Default for CgroupLimits {
    fn default() -> Self {
        Self {
            cpu_weight: 100,
            cpu_max: None,
            memory_max: None,
            pids_max: None,
        }
    }
}

/// One app's cgroup directory.
#[derive(Debug, Clone)]
pub struct Cgroup {
    path: PathBuf,
}

impl Cgroup {
    /// A cgroup for `app` under `root` (e.g. `/sys/fs/cgroup/ferris`).
    ///
    /// The directory is created if the hierarchy is writable; `attach` writes
    /// the pid and the limits. A read-only hierarchy fails here and the caller
    /// can fall back to [`Self::none`].
    ///
    /// # Errors
    ///
    /// The directory cannot be created.
    pub fn new(root: &Path, app: &str) -> Result<Self> {
        let path = root.join(app);
        std::fs::create_dir_all(&path)
            .with_context(|| format!("create cgroup {}", path.display()))?;
        Ok(Self { path })
    }

    /// A no-op cgroup. Used when the deployment has no writable hierarchy.
    #[must_use]
    #[allow(clippy::missing_const_for_fn)]
    pub fn none() -> Self {
        Self {
            path: PathBuf::new(),
        }
    }

    /// Whether this is the no-op value.
    #[must_use]
    #[allow(clippy::missing_const_for_fn)] // PathBuf::as_os_str is not const
    pub fn is_none(&self) -> bool {
        self.path.as_os_str().is_empty()
    }

    /// The cgroup directory.
    #[must_use]
    pub fn path(&self) -> &Path {
        &self.path
    }

    /// Put `pid` in this cgroup and write the configured limits.
    ///
    /// # Errors
    ///
    /// A controller file cannot be written. The caller decides whether that is
    /// fatal (production) or a warning (a rootless test host).
    pub fn attach(&self, pid: u32, limits: &CgroupLimits) -> Result<()> {
        if self.is_none() {
            return Ok(());
        }
        write(&self.path.join("cgroup.procs"), &pid.to_string())?;
        write(
            &self.path.join("cpu.weight"),
            &limits.cpu_weight.to_string(),
        )?;
        if let Some(cpu_max) = &limits.cpu_max {
            write(&self.path.join("cpu.max"), cpu_max)?;
        }
        if let Some(memory_max) = &limits.memory_max {
            write(&self.path.join("memory.max"), memory_max)?;
        }
        if let Some(pids_max) = &limits.pids_max {
            write(&self.path.join("pids.max"), pids_max)?;
        }
        Ok(())
    }
}

fn write(path: &Path, value: &str) -> Result<()> {
    std::fs::write(path, value).with_context(|| format!("write {} to {}", value, path.display()))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn attach_writes_the_pid_and_the_limits() {
        let root = std::env::temp_dir().join(format!("ferris-cgroup-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);
        let cgroup = Cgroup::new(&root, "probe").expect("cgroup dir");
        let limits = CgroupLimits {
            cpu_weight: 50,
            cpu_max: Some("50000 100000".to_string()),
            memory_max: Some("268435456".to_string()),
            pids_max: Some("64".to_string()),
        };
        cgroup.attach(4242, &limits).expect("attach");
        let read = |name: &str| std::fs::read_to_string(cgroup.path().join(name)).expect("file");
        assert_eq!(read("cgroup.procs"), "4242");
        assert_eq!(read("cpu.weight"), "50");
        assert_eq!(read("cpu.max"), "50000 100000");
        assert_eq!(read("memory.max"), "268435456");
        assert_eq!(read("pids.max"), "64");
        let _ = std::fs::remove_dir_all(&root);
    }
}
