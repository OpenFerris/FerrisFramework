//! Unit tests for [`scan_component`](super::scan_component).
//!
//! Kept in their own file: the scanner itself stays well under the repository's
//! file-size budget, and the fixtures are easier to find next to their module.

use wasmparser::MemoryType;

use super::scan::{ModuleStats, Totals, page_size, record_defined};
use super::*;

/// 64 KiB: one default-size wasm page.
const PAGE: u128 = 65_536;

fn scan(wat: &str) -> ComponentThreads {
    scan_component(&wat::parse_str(wat).expect("wat")).expect("scan")
}

#[test]
fn empty_module_reports_nothing() {
    let threads = scan("(module)");
    assert_eq!(
        threads,
        ComponentThreads {
            memories: 0,
            shared: 0,
            imported_shared: 0,
            uses_atomics: false,
            shared_min_bytes: 0,
            shared_max_bytes: 0,
            all_shared_have_max: true,
            max_defined_memories_per_module: 0,
        }
    );
    assert!(!threads.needs_threads_engine());
    assert!(!threads.requires_threads_grant());
}

#[test]
fn unshared_memory_does_not_need_threads() {
    let threads = scan("(module (memory 1 2))");
    assert_eq!(threads.memories, 1);
    assert_eq!(threads.shared, 0);
    assert_eq!(threads.imported_shared, 0);
    assert_eq!(threads.shared_min_bytes, 0);
    assert_eq!(threads.shared_max_bytes, 0);
    assert!(threads.all_shared_have_max);
    assert_eq!(threads.max_defined_memories_per_module, 1);
    assert!(!threads.needs_threads_engine());
}

#[test]
fn shared_memory_with_maximum_reports_declared_bytes() {
    let threads = scan("(module (memory 1 2 shared))");
    assert_eq!(threads.memories, 1);
    assert_eq!(threads.shared, 1);
    assert_eq!(threads.imported_shared, 0);
    assert_eq!(threads.shared_min_bytes, PAGE);
    assert_eq!(threads.shared_max_bytes, 2 * PAGE);
    assert!(threads.needs_threads_engine());
    assert!(threads.requires_threads_grant());
}

#[test]
fn multiple_shared_memories_are_summed() {
    let threads = scan("(module (memory 1 2 shared) (memory 2 4 shared))");
    assert_eq!(threads.memories, 2);
    assert_eq!(threads.shared, 2);
    assert_eq!(threads.shared_min_bytes, 3 * PAGE);
    assert_eq!(threads.shared_max_bytes, 6 * PAGE);
    assert_eq!(threads.max_defined_memories_per_module, 2);
}

#[test]
fn shared_memory_without_maximum_is_rejected() {
    // `(module (memory 1 shared))` is not expressible in WAT because the
    // text format requires the maximum; encode the section by hand.
    // Memory section: count 1, limits flags 0x02 (shared, no max), min 1.
    let bytes = b"\0asm\x01\0\0\0\x05\x03\x01\x02\x01";
    let error = scan_component(bytes).expect_err("must reject");
    assert!(matches!(error, SharedMemoryScanError::SharedWithoutMaximum));
}

#[test]
fn record_defined_rejects_shared_without_maximum() {
    let mut totals = Totals::default();
    let mut stats = ModuleStats::default();
    let ty = MemoryType {
        memory64: false,
        shared: true,
        initial: 1,
        maximum: None,
        page_size_log2: None,
    };
    let error = record_defined(&mut totals, &mut stats, &ty).expect_err("must reject");
    assert!(matches!(error, SharedMemoryScanError::SharedWithoutMaximum));
    // The type is still counted as a memory and as shared, so a caller
    // cannot mistake the failure for an unshared artifact.
    assert_eq!(totals.memories, 1);
    assert_eq!(totals.shared, 1);
}

#[test]
fn imported_shared_memory_adds_no_bytes() {
    let threads = scan(r#"(module (import "e" "m" (memory 1 4 shared)))"#);
    assert_eq!(threads.memories, 1);
    assert_eq!(threads.shared, 1);
    assert_eq!(threads.imported_shared, 1);
    assert_eq!(threads.shared_min_bytes, 0);
    assert_eq!(threads.shared_max_bytes, 0);
    assert!(threads.all_shared_have_max);
    // Imports are not defined memories, so they do not hit `memories(n)`.
    assert_eq!(threads.max_defined_memories_per_module, 0);
    assert!(threads.requires_threads_grant());
}

#[test]
fn imported_shared_memory_without_maximum_is_rejected() {
    // Module with one imported shared memory whose limits carry no max.
    // Import section, one entry: module "e", field "m", kind 0x02
    // (memory), flags 0x02 (shared, no max), min 1.
    let bytes = b"\0asm\x01\0\0\0\x02\x08\x01\x01e\x01m\x02\x02\x01";
    let error = scan_component(bytes).expect_err("must reject");
    assert!(matches!(error, SharedMemoryScanError::SharedWithoutMaximum));
}

#[test]
fn nested_core_modules_are_walked() {
    let threads = scan(
        r"(component
             (core module $a (memory 1 2 shared))
             (core module $b (memory 1))
           )",
    );
    assert_eq!(threads.memories, 2);
    assert_eq!(threads.shared, 1);
    // Neither module is instantiated in the text, so each definition counts
    // once (conservative over-approximation).
    assert_eq!(threads.shared_min_bytes, PAGE);
    assert_eq!(threads.shared_max_bytes, 2 * PAGE);
}

#[test]
fn module_instantiated_twice_doubles_the_bound() {
    let threads = scan(
        r"(component
             (core module $m (memory 1 2 shared))
             (core instance $a (instantiate $m))
             (core instance $b (instantiate $m))
           )",
    );
    assert_eq!(threads.memories, 1);
    assert_eq!(threads.shared, 1);
    assert_eq!(threads.shared_min_bytes, 2 * PAGE);
    assert_eq!(threads.shared_max_bytes, 4 * PAGE);
}

#[test]
fn nested_component_is_counted_and_multiplied() {
    let one = scan(
        r"(component
             (component $c
               (core module $m (memory 1 1 shared))
               (core instance (instantiate $m))
             )
             (instance $i (instantiate $c))
           )",
    );
    assert_eq!(one.memories, 1);
    assert_eq!(one.shared, 1);
    assert_eq!(one.shared_max_bytes, PAGE);

    let two = scan(
        r"(component
             (component $c
               (core module $m (memory 1 1 shared))
               (core instance (instantiate $m))
             )
             (instance $i (instantiate $c))
             (instance $j (instantiate $c))
           )",
    );
    assert_eq!(two.shared_max_bytes, 2 * PAGE);
}

#[test]
fn atomics_operator_needs_threads_engine() {
    let threads = scan(
        r"(module
             (memory 1 1)
             (func (result i32) (i32.atomic.load (i32.const 0)))
           )",
    );
    assert!(threads.uses_atomics);
    assert_eq!(threads.shared, 0);
    assert!(threads.needs_threads_engine());
    assert!(!threads.requires_threads_grant());
}

#[test]
fn wait_and_notify_are_atomics() {
    let threads = scan(
        r"(module
             (memory 1 1)
             (func (param i32) (result i32)
               (memory.atomic.wait32 (local.get 0) (i32.const 0) (i64.const -1)))
             (func (param i32) (result i32)
               (memory.atomic.notify (local.get 0) (i32.const 1)))
           )",
    );
    assert!(threads.uses_atomics);
}

#[test]
fn plain_load_is_not_atomics() {
    let threads = scan(
        r"(module
             (memory 1 1)
             (func (result i32) (i32.load (i32.const 0)))
           )",
    );
    assert!(!threads.uses_atomics);
    assert!(!threads.needs_threads_engine());
}

#[test]
fn invalid_bytes_are_an_error() {
    let error = scan_component(b"not wasm").expect_err("must reject");
    assert!(matches!(error, SharedMemoryScanError::Parse(_)));

    let error = scan_component(b"").expect_err("must reject");
    assert!(matches!(error, SharedMemoryScanError::Parse(_)));
}

#[test]
fn truncated_component_is_an_error() {
    let bytes = wat::parse_str(
        r"(component
             (core module $m (memory 1 1 shared))
             (core instance (instantiate $m))
           )",
    )
    .expect("wat");
    // Drop the last half of the artifact.
    let error = scan_component(&bytes[..bytes.len() / 2]).expect_err("must reject");
    assert!(matches!(error, SharedMemoryScanError::Parse(_)));
}

#[test]
fn page_size_arithmetic_handles_custom_pages_and_memory64() {
    // One-byte pages: initial 1 page, maximum 7 pages.
    let mut totals = Totals::default();
    let mut stats = ModuleStats::default();
    record_defined(
        &mut totals,
        &mut stats,
        &MemoryType {
            memory64: false,
            shared: true,
            initial: 1,
            maximum: Some(7),
            page_size_log2: Some(0),
        },
    )
    .expect("valid type");
    assert_eq!(stats.shared_min_bytes, 1);
    assert_eq!(stats.shared_max_bytes, 7);

    // A 64-bit memory's page count is a u64; bytes must not overflow u128.
    let mut totals = Totals::default();
    let mut stats = ModuleStats::default();
    record_defined(
        &mut totals,
        &mut stats,
        &MemoryType {
            memory64: true,
            shared: true,
            initial: 1,
            maximum: Some(u64::MAX),
            page_size_log2: None,
        },
    )
    .expect("valid type");
    assert_eq!(stats.shared_min_bytes, PAGE);
    assert_eq!(stats.shared_max_bytes, u128::from(u64::MAX) * PAGE);
}

#[test]
fn out_of_range_page_size_log2_saturates_instead_of_overflowing() {
    assert_eq!(
        page_size(&MemoryType {
            memory64: false,
            shared: false,
            initial: 1,
            maximum: None,
            page_size_log2: Some(200),
        }),
        u128::MAX
    );
}
