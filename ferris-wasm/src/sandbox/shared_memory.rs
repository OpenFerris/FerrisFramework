//! Static scan of a wasm module or component for threads and shared memory.
//!
//! The host policy is *threads opt-in*: a component that declares a shared
//! memory (or that needs the threads proposal for atomics) must be compiled on
//! an engine where the operator enabled threads, and the declared shared
//! memory must fit a configured cap. That decision has to be made from the
//! **artifact**, before compilation and before any guest code runs, because the
//! descriptor and the signed manifest are both attacker-controlled.
//!
//! [`scan_component`] walks the artifact with
//! [`wasmparser::Parser::parse_all`], which follows `ModuleSection` and
//! `ComponentSection` into nested core modules and nested components, and
//! returns a [`ComponentThreads`] with:
//!
//! * how many memory types the artifact declares (imports included),
//! * how many of them are shared,
//! * the declared minimum and maximum shared bytes a live instantiation could
//!   allocate,
//! * whether any `@threads` operator appears in a function body.
//!
//! ## Multiplicity
//!
//! A core module that is instantiated twice allocates its defined memories
//! twice, and a nested component that is instantiated twice runs its own core
//! instantiations twice. The scan therefore tracks the core module and
//! component index spaces of every component frame and multiplies each
//! module's declarations by the number of `instance (instantiate …)` entries
//! that target it. Nested components are multiplied by the number of times the
//! parent instantiates them.
//!
//! The index spaces are built in payload order, exactly as
//! `wasmparser::Validator` builds them: a `ModuleSection`/`ComponentSection`
//! adds a definition, and an import, alias or export of a module/component adds
//! an opaque slot (the validator's `add_entity` appends exported modules and
//! components too). Slot order therefore matches the `module_index` /
//! `component_index` the engine resolves.
//!
//! Definitions that are never instantiated still count once. This is an
//! over-approximation (a definition that provably never runs cannot allocate),
//! kept on purpose: if the index-space bookkeeping ever misses an
//! instantiation edge, the scan must over-estimate, never under-estimate.
//!
//! ## Conservative assumptions
//!
//! * **Imports add no bytes.** An imported shared memory aliases a definition
//!   elsewhere in the same artifact, so only definitions contribute bytes.
//!   An imported memory (or module, or component) that is *instantiated* cannot
//!   be attributed to a definition; that is rejected with
//!   [`SharedMemoryScanError::UnboundedInstantiation`].
//! * **Aliases and exports keep the index space aligned but stay opaque.**
//!   Instantiating a slot the artifact only aliases or exports is rejected the
//!   same way as instantiating an import.
//! * **The scan is syntactic.** Nothing here validates the artifact; malformed
//!   bytes surface as [`SharedMemoryScanError::Parse`]. Invalid memory types
//!   that parse (a shared memory without a maximum) are rejected explicitly.
//! * **Bytes are declared sizes, not committed memory.** `shared_max_bytes` is
//!   the ceiling the engine enforces on growth; `shared_min_bytes` is the
//!   initial allocation. Custom page sizes (`page_size_log2`) are honoured.
//! * **Atomics are detected by opcode**, whichever memory they target. A
//!   `@threads` instruction needs `wasm_threads` even without a shared memory.
//! * **Nesting is capped** at `MAX_NESTING` frames; the bound keeps the
//!   recursive total in `ComponentStats::live_shared` from becoming a stack
//!   overflow on a hostile artifact. Real components nest a handful of levels.

use wasmparser::Parser;

/// Bytes in a linear-memory page when the type does not declare a custom size.
const DEFAULT_PAGE_SIZE: u128 = 1 << 16;

/// Deepest module/component nesting the scanner follows.
const MAX_NESTING: usize = 100;

/// What a wasm artifact declares about threads and shared memory.
///
/// Produced by [`scan_component`]; it describes the whole artifact, nested
/// modules and components included.
#[derive(Debug, Default, Clone, PartialEq, Eq)]
pub struct ComponentThreads {
    /// Every memory type declared or imported in every core module.
    ///
    /// Counts declarations, not live instances: a module instantiated twice is
    /// still one declaration here. Use it for diagnostics and the
    /// "does the artifact need threads at all" question.
    pub memories: usize,
    /// Every `shared` memory type, declared or imported, in every core module.
    ///
    /// Non-zero means the artifact cannot even be *validated* without the
    /// threads proposal, so it may only load when threads are enabled and the
    /// app declared and was approved for the `threads` capability.
    pub shared: usize,
    /// How many of [`Self::shared`] are imports (aliases of a definition, so
    /// they add no bytes).
    pub imported_shared: usize,
    /// Some function body uses a `@threads` operator.
    ///
    /// Atomics need the threaded engine even when no memory is shared; they do
    /// **not** by themselves require the `threads` grant.
    pub uses_atomics: bool,
    /// Declared initial shared memory a live artifact can allocate, in bytes.
    ///
    /// Sum over defined shared memories of `initial × page_size`, multiplied by
    /// the number of times the containing module and component are
    /// instantiated. Valid types have `initial <= maximum`.
    pub shared_min_bytes: u128,
    /// Declared maximum shared memory a live artifact can allocate, in bytes.
    ///
    /// Sum over defined shared memories of `maximum × page_size`, multiplied by
    /// the number of live instantiations. The engine enforces each memory's
    /// declared maximum on every grow, so this is the hard ceiling the policy
    /// cap must compare against.
    pub shared_max_bytes: u128,
    /// Every shared memory type seen declares a maximum.
    ///
    /// Always `true` for a successful scan: a shared type without a maximum is
    /// rejected with [`SharedMemoryScanError::SharedWithoutMaximum`]. The field
    /// stays so a caller can assert the fail-closed invariant on a value it did
    /// not scan itself.
    pub all_shared_have_max: bool,
    /// Largest number of memories a single core module defines.
    ///
    /// `StoreLimits::memories(n)` counts **defined** memories per core
    /// instance, imported ones excluded, so this is the number to compare with
    /// it.
    pub max_defined_memories_per_module: usize,
}

impl ComponentThreads {
    /// The artifact needs an engine with the threads proposal enabled.
    ///
    /// True for a shared memory *or* a `@threads` operator: a base engine with
    /// `wasm_threads = false` rejects both at validation.
    #[must_use]
    pub const fn needs_threads_engine(&self) -> bool {
        self.shared > 0 || self.uses_atomics
    }

    /// The artifact needs the `threads` capability, not only the engine.
    ///
    /// The policy gate is about memory the guest can share, which is what
    /// `atomic.wait` needs; atomics alone are not a capability.
    #[must_use]
    pub const fn requires_threads_grant(&self) -> bool {
        self.shared > 0
    }
}

/// Why an artifact could not be scanned.
#[derive(Debug, thiserror::Error)]
pub enum SharedMemoryScanError {
    /// The bytes are not a well-formed module or component.
    #[error("invalid wasm: {0}")]
    Parse(#[from] wasmparser::BinaryReaderError),
    /// A shared memory type declares no maximum.
    ///
    /// The validator also rejects this, but the scan must not rely on a later
    /// stage to notice.
    #[error("a shared memory must declare a maximum size")]
    SharedWithoutMaximum,
    /// An instantiation targets a module or component the artifact does not
    /// define (an import, an alias or an export duplicate), so its memory
    /// cannot be bounded from the bytes alone.
    #[error("cannot bound the shared memory of a {kind} that is not defined in the artifact")]
    UnboundedInstantiation {
        /// `"core module"` or `"component"`.
        kind: &'static str,
    },
    /// Module/component nesting exceeds `MAX_NESTING`.
    #[error("module/component nesting exceeds {MAX_NESTING} levels")]
    TooDeeplyNested,
    /// A section that only makes sense inside a component appeared outside one.
    #[error("unexpected {section} section outside a containing component")]
    UnexpectedSection {
        /// The section name.
        section: &'static str,
    },
    /// The payload stream ended with an open module/component frame.
    #[error("the wasm stream ended before the artifact's end marker")]
    Truncated,
}

mod scan;

/// Scan a module or component for threads and shared memory.
///
/// Reads the whole artifact, including nested core modules and nested
/// components. Returns a typed error on malformed bytes, on a shared memory
/// without a maximum, or on an instantiation the scan cannot attribute to a
/// definition (fail closed).
///
/// # Errors
///
/// Returns [`SharedMemoryScanError`] when the bytes do not parse as a module or
/// component, when a shared memory has no declared maximum, when an
/// instantiation targets a module or component that is imported, aliased or
/// exported rather than defined, or when nesting exceeds `MAX_NESTING`.
pub fn scan_component(bytes: &[u8]) -> Result<ComponentThreads, SharedMemoryScanError> {
    let mut scanner = scan::Scanner::new();
    for payload in Parser::new(0).parse_all(bytes) {
        scanner.apply(payload?)?;
    }
    scanner.finish()
}

#[cfg(test)]
mod tests;
