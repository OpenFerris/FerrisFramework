//! Process-local, per-app cache behind `platform::cache-*`.
//!
//! The contract is deliberately small: text values, one namespace per app and
//! a hard ceiling on key, value, TTL and per-app memory. The store is shared by
//! **every** [`HostState`](super::HostState) in the process — one
//! [`RealHostApi`](crate::host_impl::RealHostApi) is built per plugin instance,
//! so a field on it would not survive an instance reload — and it is keyed by
//! the app name, never by the session or the user.
//!
//! This is **not** Redis: entries live in this process's memory, are invisible
//! to another process and disappear on restart. That is the documented limit
//! (see `platform` in `wit/ferris.wit`), not an implementation detail.
//!
//! Capacity is handled by eviction, never by a failure: a write first drops the
//! app's expired entries, then the oldest live ones, until the entry and byte
//! caps fit. A single entry is bounded well below the per-app byte cap, so a
//! valid write always has room.

// The module is `pub(crate)` so `host_impl` can reach the store; making the
// items `pub` would not widen their real visibility, but clippy suggests it.
#![allow(clippy::redundant_pub_crate)]

use std::collections::{BTreeMap, BTreeSet, HashMap};
use std::sync::LazyLock;
use std::time::{Duration, Instant};

use parking_lot::Mutex;

/// Maximum key length in bytes. A longer key is `validation-failed`.
pub(crate) const MAX_KEY_BYTES: usize = 256;

/// Maximum value length in bytes (64 KiB). A larger value is
/// `validation-failed`; the guest may store JSON, not blobs.
pub(crate) const MAX_VALUE_BYTES: usize = 64 * 1024;

/// Maximum TTL in seconds (24 hours). A larger TTL is `validation-failed`.
pub(crate) const MAX_TTL_SECONDS: u32 = 24 * 60 * 60;

/// Maximum number of live entries one app may hold.
pub(crate) const MAX_ENTRIES_PER_APP: usize = 1024;

/// Maximum bytes (keys plus values) one app may hold (4 MiB).
pub(crate) const MAX_BYTES_PER_APP: usize = 4 * 1024 * 1024;

struct Entry {
    value: String,
    /// `None` means "until evicted"; `Some` is the monotonic deadline.
    expires_at: Option<Instant>,
    /// Insertion order, used to evict the oldest entry when the app is full.
    sequence: u64,
}

impl Entry {
    fn is_live(&self, now: Instant) -> bool {
        self.expires_at.is_none_or(|deadline| now < deadline)
    }

    const fn size(&self, key: &str) -> usize {
        key.len().saturating_add(self.value.len())
    }
}

#[derive(Default)]
struct AppCache {
    entries: HashMap<String, Entry>,
    /// Insertion order (`sequence` → key). `pop_first` evicts the oldest entry
    /// in O(log n); the previous shape scanned every entry for the minimum on
    /// each write.
    order: BTreeMap<u64, String>,
    /// TTL deadlines, earliest first (`(deadline, sequence)`, which is unique).
    /// Purging walks only the entries that actually expired instead of
    /// re-testing the whole app on every write.
    expiries: BTreeSet<(Instant, u64)>,
    /// Incremental byte total (keys plus values). Every insert, overwrite,
    /// delete and eviction adjusts it, so no write recomputes the sum.
    bytes: usize,
    sequence: u64,
}

impl AppCache {
    /// Remove `key` (if any), keeping the order index, the deadline index and
    /// the byte total consistent.
    fn remove_entry(&mut self, key: &str) -> Option<Entry> {
        let entry = self.entries.remove(key)?;
        self.bytes = self.bytes.saturating_sub(entry.size(key));
        self.order.remove(&entry.sequence);
        if let Some(deadline) = entry.expires_at {
            self.expiries.remove(&(deadline, entry.sequence));
        }
        Some(entry)
    }

    /// Drop every entry whose deadline has passed, in deadline order.
    ///
    /// Only the expired prefix is visited, so a write is O(log n + expired)
    /// instead of O(n) over the whole namespace.
    fn purge_expired(&mut self, now: Instant) {
        loop {
            let Some(&(deadline, sequence)) = self.expiries.first() else {
                return;
            };
            // `Entry::is_live` is `now < deadline`, so `deadline <= now` has
            // expired.
            if deadline > now {
                return;
            }
            self.expiries.remove(&(deadline, sequence));
            let Some(key) = self.order.get(&sequence).cloned() else {
                continue;
            };
            if self
                .entries
                .get(&key)
                .is_some_and(|entry| entry.sequence == sequence)
            {
                self.remove_entry(&key);
            }
        }
    }

    /// Remove the entry inserted first. The caller already checked that at
    /// least one entry exists.
    fn evict_oldest(&mut self) {
        let Some((_, key)) = self.order.first_key_value() else {
            return;
        };
        let key = key.clone();
        self.remove_entry(&key);
    }
}

/// The process-wide cache. One instance for the whole binary, shared by every
/// plugin instance and namespaced by app name.
#[derive(Default)]
pub(crate) struct CacheStore {
    apps: Mutex<HashMap<String, AppCache>>,
}

// The lock is held only for the in-memory map operation and released on return;
// there is no `.await` inside it, so clippy's early-drop suggestion would not
// shorten the critical section.
#[allow(clippy::significant_drop_tightening)]
impl CacheStore {
    #[must_use]
    pub(crate) fn new() -> Self {
        Self::default()
    }

    /// Read `key` from `app`'s namespace, lazily dropping it when expired.
    ///
    /// # Errors
    ///
    /// `validation-failed` for an empty or oversized key.
    pub(crate) fn get(&self, app: &str, key: &str) -> anyhow::Result<Option<String>> {
        self.get_at(app, key, Instant::now())
    }

    /// Store `value` under `key` in `app`'s namespace.
    ///
    /// # Errors
    ///
    /// `validation-failed` for an empty or oversized key, an oversized value or
    /// an excessive TTL. Capacity pressure evicts instead of failing.
    pub(crate) fn set(
        &self,
        app: &str,
        key: &str,
        value: &str,
        ttl_seconds: Option<u32>,
    ) -> anyhow::Result<()> {
        self.set_at(app, key, value, ttl_seconds, Instant::now())
    }

    /// Remove `key` from `app`'s namespace, answering whether it was live.
    ///
    /// # Errors
    ///
    /// `validation-failed` for an empty or oversized key.
    pub(crate) fn delete(&self, app: &str, key: &str) -> anyhow::Result<bool> {
        self.delete_at(app, key, Instant::now())
    }

    /// Drop every entry of `app`; no other namespace is touched.
    pub(crate) fn clear(&self, app: &str) {
        self.apps.lock().remove(app);
    }

    fn get_at(&self, app: &str, key: &str, now: Instant) -> anyhow::Result<Option<String>> {
        validate_key(key)?;
        let mut apps = self.apps.lock();
        let Some(cache) = apps.get_mut(app) else {
            return Ok(None);
        };
        if let Some(entry) = cache.entries.get(key)
            && entry.is_live(now)
        {
            return Ok(Some(entry.value.clone()));
        }
        // Missing or expired: dropping an expired row here is the lazy cleanup.
        cache.remove_entry(key);
        Ok(None)
    }

    fn set_at(
        &self,
        app: &str,
        key: &str,
        value: &str,
        ttl_seconds: Option<u32>,
        now: Instant,
    ) -> anyhow::Result<()> {
        validate_key(key)?;
        validate_value(value)?;
        validate_ttl(ttl_seconds)?;

        let size = key.len().saturating_add(value.len());
        if size > MAX_BYTES_PER_APP {
            return Err(invalid(format!(
                "cache entry is {size} bytes; the per-app maximum is {MAX_BYTES_PER_APP}"
            )));
        }
        let expires_at = ttl_seconds
            .filter(|seconds| *seconds > 0)
            .map(|seconds| now + Duration::from_secs(u64::from(seconds)));

        let mut apps = self.apps.lock();
        let cache = apps.entry(app.to_string()).or_default();
        // Lazy cleanup: an expired row never occupies room or shows up later.
        cache.purge_expired(now);
        // Replacing a key removes the previous entry (and its size) first, so
        // the byte total never double-counts it.
        cache.remove_entry(key);
        while !cache.entries.is_empty()
            && (cache.entries.len() >= MAX_ENTRIES_PER_APP
                || cache.bytes.saturating_add(size) > MAX_BYTES_PER_APP)
        {
            cache.evict_oldest();
        }
        cache.sequence = cache.sequence.wrapping_add(1);
        let sequence = cache.sequence;
        cache.order.insert(sequence, key.to_string());
        if let Some(deadline) = expires_at {
            cache.expiries.insert((deadline, sequence));
        }
        cache.entries.insert(
            key.to_string(),
            Entry {
                value: value.to_string(),
                expires_at,
                sequence,
            },
        );
        cache.bytes = cache.bytes.saturating_add(size);
        Ok(())
    }

    fn delete_at(&self, app: &str, key: &str, now: Instant) -> anyhow::Result<bool> {
        validate_key(key)?;
        let mut apps = self.apps.lock();
        let Some(cache) = apps.get_mut(app) else {
            return Ok(false);
        };
        let Some(entry) = cache.remove_entry(key) else {
            return Ok(false);
        };
        Ok(entry.is_live(now))
    }

    #[cfg(test)]
    fn entry_count(&self, app: &str) -> usize {
        self.apps
            .lock()
            .get(app)
            .map_or(0, |cache| cache.entries.len())
    }

    /// The incrementally maintained byte total, for the accounting test.
    #[cfg(test)]
    fn byte_count(&self, app: &str) -> usize {
        self.apps.lock().get(app).map_or(0, |cache| cache.bytes)
    }
}

/// The process-wide store every [`RealHostApi`](crate::host_impl::RealHostApi)
/// reaches. `LazyLock` keeps boot free for a host that never uses the cache.
static STORE: LazyLock<CacheStore> = LazyLock::new(CacheStore::new);

pub(crate) fn store() -> &'static CacheStore {
    &STORE
}

fn validate_key(key: &str) -> anyhow::Result<()> {
    if key.is_empty() {
        return Err(invalid("cache key must not be empty"));
    }
    if key.len() > MAX_KEY_BYTES {
        return Err(invalid(format!(
            "cache key is {} bytes; the maximum is {MAX_KEY_BYTES}",
            key.len()
        )));
    }
    Ok(())
}

fn validate_value(value: &str) -> anyhow::Result<()> {
    if value.len() > MAX_VALUE_BYTES {
        return Err(invalid(format!(
            "cache value is {} bytes; the maximum is {MAX_VALUE_BYTES}",
            value.len()
        )));
    }
    Ok(())
}

fn validate_ttl(ttl_seconds: Option<u32>) -> anyhow::Result<()> {
    if let Some(seconds) = ttl_seconds
        && seconds > MAX_TTL_SECONDS
    {
        return Err(invalid(format!(
            "cache TTL is {seconds}s; the maximum is {MAX_TTL_SECONDS}s"
        )));
    }
    Ok(())
}

/// Build a `validation-failed` error the bridge classifies as the WIT variant.
fn invalid(message: impl Into<String>) -> anyhow::Error {
    ferris_core::Error::Validation(ferris_core::ValidationError::Invalid(message.into())).into()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn assert_validation(error: &anyhow::Error) {
        assert!(
            matches!(
                error.downcast_ref::<ferris_core::Error>(),
                Some(ferris_core::Error::Validation(
                    ferris_core::ValidationError::Invalid(_)
                ))
            ),
            "expected validation-failed, got {error:?}"
        );
    }

    #[test]
    fn set_get_delete_and_clear_round_trip() {
        let store = CacheStore::new();
        assert_eq!(store.get("app", "k").expect("get"), None);
        store.set("app", "k", "v", None).expect("set");
        assert_eq!(store.get("app", "k").expect("get").as_deref(), Some("v"));

        // Replacing a key keeps one entry, not two.
        store.set("app", "k", "v2", None).expect("replace");
        assert_eq!(store.get("app", "k").expect("get").as_deref(), Some("v2"));
        assert_eq!(store.entry_count("app"), 1);

        assert!(store.delete("app", "k").expect("delete"));
        assert!(!store.delete("app", "k").expect("delete again"));
        assert_eq!(store.get("app", "k").expect("get"), None);

        store.set("app", "one", "1", None).expect("set");
        store.set("app", "two", "2", None).expect("set");
        store.clear("app");
        assert_eq!(store.entry_count("app"), 0);
        assert_eq!(store.get("app", "one").expect("get"), None);
        assert_eq!(store.get("app", "two").expect("get"), None);
    }

    #[test]
    fn apps_never_share_a_namespace() {
        let store = CacheStore::new();
        store.set("app-a", "k", "a", None).expect("set a");
        store.set("app-b", "k", "b", None).expect("set b");

        assert_eq!(store.get("app-a", "k").expect("get").as_deref(), Some("a"));
        assert_eq!(store.get("app-b", "k").expect("get").as_deref(), Some("b"));

        store.delete("app-a", "k").expect("delete a");
        assert_eq!(store.get("app-a", "k").expect("get"), None);
        assert_eq!(
            store.get("app-b", "k").expect("get").as_deref(),
            Some("b"),
            "deleting one app's key must not touch another app's copy"
        );

        store.clear("app-b");
        store.set("app-c", "k", "c", None).expect("set c");
        assert_eq!(store.get("app-c", "k").expect("get").as_deref(), Some("c"));
    }

    #[test]
    fn ttl_expires_and_is_dropped_lazily() {
        let store = CacheStore::new();
        let start = Instant::now();
        store.set_at("app", "k", "v", Some(10), start).expect("set");

        assert_eq!(
            store
                .get_at("app", "k", start + Duration::from_secs(9))
                .expect("fresh"),
            Some("v".to_string())
        );
        assert_eq!(
            store
                .get_at("app", "k", start + Duration::from_secs(10))
                .expect("expired"),
            None
        );
        assert_eq!(store.entry_count("app"), 0, "a read drops the expired row");
    }

    #[test]
    fn a_set_purges_expired_rows_for_that_app() {
        let store = CacheStore::new();
        let start = Instant::now();
        store
            .set_at("app", "old", "v", Some(1), start)
            .expect("set old");
        store
            .set_at("app", "new", "v", None, start + Duration::from_secs(2))
            .expect("set new");

        assert_eq!(store.entry_count("app"), 1);
        assert_eq!(store.get("app", "old").expect("get"), None);
        assert_eq!(store.get("app", "new").expect("get").as_deref(), Some("v"));
    }

    #[test]
    fn none_and_zero_ttl_mean_no_expiry() {
        let store = CacheStore::new();
        let start = Instant::now();
        store
            .set_at("app", "forever", "v", None, start)
            .expect("set");
        store
            .set_at("app", "zero", "v", Some(0), start)
            .expect("set");

        let far_future = start + Duration::from_secs(u64::from(MAX_TTL_SECONDS)) * 10;
        assert_eq!(
            store.get_at("app", "forever", far_future).expect("get"),
            Some("v".to_string())
        );
        assert_eq!(
            store.get_at("app", "zero", far_future).expect("get"),
            Some("v".to_string())
        );
    }

    #[test]
    fn invalid_keys_values_and_ttls_are_validation_failed() {
        let store = CacheStore::new();

        assert_validation(&store.get("app", "").expect_err("empty key"));
        assert_validation(
            &store
                .set("app", &"k".repeat(MAX_KEY_BYTES + 1), "v", None)
                .expect_err("oversized key"),
        );
        assert_validation(
            &store
                .set("app", "k", &"v".repeat(MAX_VALUE_BYTES + 1), None)
                .expect_err("oversized value"),
        );
        assert_validation(
            &store
                .set("app", "k", "v", Some(MAX_TTL_SECONDS + 1))
                .expect_err("excessive TTL"),
        );
        assert_validation(&store.delete("app", "").expect_err("empty key"));

        // The documented boundaries themselves are accepted.
        store
            .set(
                "app",
                &"k".repeat(MAX_KEY_BYTES),
                &"v".repeat(MAX_VALUE_BYTES),
                Some(MAX_TTL_SECONDS),
            )
            .expect("boundary values are valid");
        assert_eq!(store.entry_count("app"), 1);
    }

    /// The byte total is maintained incrementally: an overwrite replaces the
    /// previous size instead of adding to it, and a delete subtracts exactly
    /// the entry it removed. A regression here would silently shrink or grow
    /// the accounting (and therefore the eviction threshold).
    #[test]
    fn the_byte_total_tracks_insert_overwrite_and_delete() {
        let store = CacheStore::new();
        store.set("app", "k", "12345", None).expect("insert");
        assert_eq!(store.byte_count("app"), "k".len() + 5);

        store.set("app", "k", "12", None).expect("overwrite");
        assert_eq!(
            store.byte_count("app"),
            "k".len() + 2,
            "an overwrite replaces the previous entry's size"
        );

        store.set("app", "other", "abc", None).expect("second key");
        assert_eq!(
            store.byte_count("app"),
            ("k".len() + 2) + ("other".len() + 3)
        );

        assert!(store.delete("app", "other").expect("delete"));
        assert_eq!(store.byte_count("app"), "k".len() + 2);

        store.clear("app");
        assert_eq!(store.byte_count("app"), 0);
    }

    /// TTLs are purged in deadline order, not insertion order: a short-lived
    /// key inserted after a long-lived one expires first, and the write that
    /// notices it only drops that entry.
    #[test]
    fn expired_entries_are_purged_by_deadline_not_insertion_order() {
        let store = CacheStore::new();
        let start = Instant::now();
        store
            .set_at("app", "long", "v", Some(10), start)
            .expect("long ttl");
        store
            .set_at("app", "short", "v", Some(1), start)
            .expect("short ttl");

        let later = start + Duration::from_secs(2);
        store
            .set_at("app", "new", "v", None, later)
            .expect("write after the short deadline");

        assert_eq!(
            store.get_at("app", "short", later).expect("short is gone"),
            None
        );
        assert_eq!(store.entry_count("app"), 2, "the long entry survives");
        assert_eq!(
            store.get_at("app", "long", later).expect("long is live"),
            Some("v".to_string())
        );
    }

    #[test]
    fn the_entry_cap_evicts_the_oldest_entry() {
        let store = CacheStore::new();
        for index in 0..MAX_ENTRIES_PER_APP {
            store
                .set("app", &format!("k{index}"), "v", None)
                .expect("set");
        }
        store.set("app", "new", "v", None).expect("set");

        assert_eq!(store.entry_count("app"), MAX_ENTRIES_PER_APP);
        assert_eq!(store.get("app", "k0").expect("get"), None);
        assert_eq!(store.get("app", "new").expect("get").as_deref(), Some("v"));
    }

    /// Overwriting a key inserts it again at the newest position (the old
    /// `sequence` was discarded), so the next eviction takes the entry that
    /// has been untouched the longest.
    #[test]
    fn an_overwritten_key_moves_to_the_newest_position() {
        let store = CacheStore::new();
        for index in 0..MAX_ENTRIES_PER_APP {
            store
                .set("app", &format!("k{index}"), "v", None)
                .expect("set");
        }
        store.set("app", "k0", "v2", None).expect("refresh");
        store.set("app", "new", "v", None).expect("set");

        assert_eq!(store.entry_count("app"), MAX_ENTRIES_PER_APP);
        assert_eq!(
            store.get("app", "k0").expect("get").as_deref(),
            Some("v2"),
            "the refreshed key is no longer the oldest"
        );
        assert_eq!(
            store.get("app", "k1").expect("get"),
            None,
            "the entry inserted after it is the one evicted"
        );
    }

    #[test]
    fn the_byte_cap_evicts_until_the_new_value_fits() {
        let store = CacheStore::new();
        let value = "v".repeat(MAX_VALUE_BYTES);
        // Keys are four bytes (`k000`), so the cap fits fewer entries than the
        // value alone would suggest.
        let per_entry = 4 + MAX_VALUE_BYTES;
        let capacity = MAX_BYTES_PER_APP / per_entry;
        for index in 0..=capacity {
            store
                .set("app", &format!("k{index:03}"), &value, None)
                .expect("set");
        }

        assert!(
            store.entry_count("app") <= capacity + 1,
            "the byte cap bounds the entry count"
        );
        assert_eq!(store.get("app", "k000").expect("get"), None);
        assert_eq!(
            store.get("app", &format!("k{capacity:03}")).expect("get"),
            Some(value)
        );
    }
}
