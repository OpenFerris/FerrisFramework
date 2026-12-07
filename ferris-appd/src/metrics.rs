//! Per-process observability for one app.
//!
//! The in-process wasm counter cannot see a guest's RSS once the app lives in
//! another process; the OS is the source of truth. `/proc` is Linux-specific;
//! on another host the read fails and the supervisor reports the error instead
//! of inventing a number.

use anyhow::{Context, Result};

/// What the supervisor reports for one app process.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct ProcessMetrics {
    /// Resident set size in bytes (`VmRSS`).
    pub rss_bytes: u64,
    /// User CPU time in milliseconds.
    pub cpu_user_ms: u64,
    /// System CPU time in milliseconds.
    pub cpu_system_ms: u64,
}

/// Read `/proc/<pid>`.
///
/// The tick rate is assumed to be the Linux default of 100 Hz; a deployment
/// with a different `HZ` must convert with `getconf CLK_TCK`.
///
/// # Errors
///
/// The pid has no `/proc` entry or the files have an unexpected shape.
pub fn read(pid: u32) -> Result<ProcessMetrics> {
    let status = std::fs::read_to_string(format!("/proc/{pid}/status"))
        .with_context(|| format!("read /proc/{pid}/status"))?;
    let rss_kib = status
        .lines()
        .find_map(|line| line.strip_prefix("VmRSS:"))
        .and_then(|value| value.split_whitespace().next())
        .and_then(|value| value.parse::<u64>().ok())
        .context("VmRSS is missing from /proc status")?;

    let stat = std::fs::read_to_string(format!("/proc/{pid}/stat"))
        .with_context(|| format!("read /proc/{pid}/stat"))?;
    let after_comm = stat.rsplit_once(')').context("comm field")?.1;
    let fields: Vec<&str> = after_comm.split_whitespace().collect();
    // state is field 0 after `)`, so utime (field 14) is index 11 and stime
    // (field 15) index 12.
    let utime = fields
        .get(11)
        .and_then(|value| value.parse::<u64>().ok())
        .context("utime is missing from /proc stat")?;
    let stime = fields
        .get(12)
        .and_then(|value| value.parse::<u64>().ok())
        .context("stime is missing from /proc stat")?;

    Ok(ProcessMetrics {
        rss_bytes: rss_kib.saturating_mul(1024),
        cpu_user_ms: utime.saturating_mul(10),
        cpu_system_ms: stime.saturating_mul(10),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reading_this_process_reports_rss() {
        let metrics = read(std::process::id()).expect("read self");
        assert!(metrics.rss_bytes > 0, "{metrics:?}");
    }
}
