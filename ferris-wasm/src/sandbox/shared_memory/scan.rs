//! Payload walk behind [`scan_component`](super::scan_component).
//!
//! Split from the public contract so the module that documents the scan stays
//! readable: everything here is bookkeeping over the payload stream.

use wasmparser::{ComponentExternalKind, Encoding, MemoryType, Operator, Payload, TypeRef};

use super::{ComponentThreads, DEFAULT_PAGE_SIZE, MAX_NESTING, SharedMemoryScanError};

/// One walk over the payload stream.
pub(super) struct Scanner {
    frames: Vec<Frame>,
    totals: Totals,
}

impl Scanner {
    pub(super) fn new() -> Self {
        Self {
            frames: Vec::new(),
            totals: Totals::default(),
        }
    }

    /// Fold one payload into the running state.
    // One arm per payload the scan needs; the dispatch table is the map of the
    // format and reads better as one match than as a set of callbacks.
    #[allow(clippy::too_many_lines)]
    pub(super) fn apply(&mut self, payload: Payload<'_>) -> Result<(), SharedMemoryScanError> {
        match payload {
            Payload::Version { encoding, .. } => {
                if self.frames.is_empty() {
                    self.frames.push(match encoding {
                        Encoding::Module => Frame::module(None),
                        Encoding::Component => Frame::component(None),
                    });
                }
                // A nested frame was pushed by the `ModuleSection` /
                // `ComponentSection` payload immediately before this header.
            }

            Payload::ModuleSection { .. } => {
                let parent = top_component(&mut self.frames, "core module")?;
                let slot = parent.push_module_definition();
                check_nesting(self.frames.len())?;
                self.frames.push(Frame::module(Some(slot)));
            }

            Payload::ComponentSection { .. } => {
                let parent = top_component(&mut self.frames, "component")?;
                let slot = parent.push_component_definition();
                check_nesting(self.frames.len())?;
                self.frames.push(Frame::component(Some(slot)));
            }

            Payload::MemorySection(reader) => {
                let stats = top_module(&mut self.frames, "memory")?;
                for ty in reader {
                    record_defined(&mut self.totals, stats, &ty?)?;
                }
            }

            Payload::ImportSection(reader) => {
                top_module(&mut self.frames, "import")?;
                for group in reader {
                    for import in group? {
                        let (_offset, import) = import?;
                        if let TypeRef::Memory(ty) = import.ty {
                            record_import(&mut self.totals, &ty)?;
                        }
                    }
                }
            }

            Payload::CodeSectionEntry(body) => {
                if !self.totals.uses_atomics {
                    for op in body.get_operators_reader()? {
                        if is_threads_operator(&op?) {
                            self.totals.uses_atomics = true;
                            break;
                        }
                    }
                }
            }

            Payload::ComponentImportSection(reader) => {
                let component = top_component(&mut self.frames, "component import")?;
                for import in reader {
                    match import?.ty.kind() {
                        ComponentExternalKind::Module => {
                            component.push_opaque_module();
                        }
                        ComponentExternalKind::Component => {
                            component.push_opaque_component();
                        }
                        _ => {}
                    }
                }
            }

            // A component alias can bring a module or component into this
            // component's index space. The scan cannot follow it, so the slot
            // stays opaque and instantiating it is rejected.
            Payload::ComponentAliasSection(reader) => {
                let component = top_component(&mut self.frames, "component alias")?;
                for alias in reader {
                    match alias? {
                        wasmparser::ComponentAlias::InstanceExport { kind, .. } => match kind {
                            ComponentExternalKind::Module => {
                                component.push_opaque_module();
                            }
                            ComponentExternalKind::Component => {
                                component.push_opaque_component();
                            }
                            _ => {}
                        },
                        wasmparser::ComponentAlias::Outer { kind, .. } => match kind {
                            wasmparser::ComponentOuterAliasKind::CoreModule => {
                                component.push_opaque_module();
                            }
                            wasmparser::ComponentOuterAliasKind::Component => {
                                component.push_opaque_component();
                            }
                            _ => {}
                        },
                        wasmparser::ComponentAlias::CoreInstanceExport { .. } => {}
                    }
                }
            }

            // The validator adds an exported core module or component to the
            // corresponding index space, so mirror it and keep later
            // `instantiate` indices aligned.
            Payload::ComponentExportSection(reader) => {
                let component = top_component(&mut self.frames, "component export")?;
                for export in reader {
                    match export?.kind {
                        ComponentExternalKind::Module => {
                            component.push_opaque_module();
                        }
                        ComponentExternalKind::Component => {
                            component.push_opaque_component();
                        }
                        _ => {}
                    }
                }
            }

            Payload::InstanceSection(reader) => {
                let component = top_component(&mut self.frames, "core instance")?;
                for instance in reader {
                    if let wasmparser::Instance::Instantiate { module_index, .. } = instance? {
                        component.instantiate_module(module_index)?;
                    }
                }
            }

            Payload::ComponentInstanceSection(reader) => {
                let component = top_component(&mut self.frames, "component instance")?;
                for instance in reader {
                    if let wasmparser::ComponentInstance::Instantiate {
                        component_index, ..
                    } = instance?
                    {
                        component.instantiate_component(component_index)?;
                    }
                }
            }

            // A nested module/component ends here; the root `End` is left for
            // `finish`, which needs the complete root frame.
            Payload::End(_) if self.frames.len() > 1 => {
                close_frame(&mut self.frames, &mut self.totals)?;
            }

            _ => {}
        }
        Ok(())
    }

    /// Turn the finished root frame into the public summary.
    pub(super) fn finish(mut self) -> Result<ComponentThreads, SharedMemoryScanError> {
        if self.frames.len() != 1 {
            return Err(SharedMemoryScanError::Truncated);
        }
        let root = self.frames.pop().ok_or(SharedMemoryScanError::Truncated)?;
        let (shared_min_bytes, shared_max_bytes) = match root {
            Frame::Module { stats, .. } => {
                self.totals.note_defined_memories(stats.defined_memories);
                (stats.shared_min_bytes, stats.shared_max_bytes)
            }
            Frame::Component { stats, .. } => stats.live_shared(),
        };

        Ok(ComponentThreads {
            memories: self.totals.memories,
            shared: self.totals.shared,
            imported_shared: self.totals.imported_shared,
            uses_atomics: self.totals.uses_atomics,
            shared_min_bytes,
            shared_max_bytes,
            all_shared_have_max: true,
            max_defined_memories_per_module: self.totals.max_defined_memories_per_module,
        })
    }
}

/// Running totals over the whole artifact.
#[derive(Debug, Default)]
pub(super) struct Totals {
    pub(super) memories: usize,
    pub(super) shared: usize,
    imported_shared: usize,
    uses_atomics: bool,
    max_defined_memories_per_module: usize,
}

impl Totals {
    /// Remember `defined` if it is the largest per-module count so far.
    fn note_defined_memories(&mut self, defined: usize) {
        self.max_defined_memories_per_module = self.max_defined_memories_per_module.max(defined);
    }
}

/// What one core module declares.
#[derive(Debug, Default, Clone, Copy, PartialEq, Eq)]
pub(super) struct ModuleStats {
    /// Memories the module *defines* (imports excluded; they are not counted by
    /// `StoreLimits::memories`).
    defined_memories: usize,
    pub(super) shared_min_bytes: u128,
    pub(super) shared_max_bytes: u128,
}

/// A slot in one component's core module index space.
#[derive(Debug, Clone, Copy)]
enum ModuleSlot {
    /// A module defined by a `ModuleSection` in this component.
    Defined(ModuleStats),
    /// A module imported, aliased or exported into this component. Its bytes
    /// are unknown; instantiating it fails closed.
    Opaque,
}

/// A slot in one component's component index space.
#[derive(Debug, Clone)]
enum ComponentSlot {
    /// A component defined by a `ComponentSection` in this component.
    Defined(ComponentStats),
    /// A component imported, aliased or exported into this component.
    Opaque,
}

/// Everything one component frame tracks.
#[derive(Debug, Default, Clone)]
struct ComponentStats {
    /// Core module index space, in the order the validator builds it.
    modules: Vec<ModuleSlot>,
    /// `instance (instantiate …)` count per core module slot.
    module_instantiations: Vec<u64>,
    /// Component index space, in the order the validator builds it.
    components: Vec<ComponentSlot>,
    /// Component instantiations per component slot.
    component_instantiations: Vec<u64>,
}

impl ComponentStats {
    /// Append a slot for a `ModuleSection` and return its index.
    fn push_module_definition(&mut self) -> usize {
        self.modules
            .push(ModuleSlot::Defined(ModuleStats::default()));
        self.module_instantiations.push(0);
        self.modules.len() - 1
    }

    /// Append an opaque module slot.
    fn push_opaque_module(&mut self) {
        self.modules.push(ModuleSlot::Opaque);
        self.module_instantiations.push(0);
    }

    /// Append a slot for a `ComponentSection` and return its index.
    fn push_component_definition(&mut self) -> usize {
        self.components
            .push(ComponentSlot::Defined(Self::default()));
        self.component_instantiations.push(0);
        self.components.len() - 1
    }

    /// Append an opaque component slot.
    fn push_opaque_component(&mut self) {
        self.components.push(ComponentSlot::Opaque);
        self.component_instantiations.push(0);
    }

    /// Count one instantiation of the module in `index`.
    fn instantiate_module(&mut self, index: u32) -> Result<(), SharedMemoryScanError> {
        let idx = index as usize;
        if matches!(self.modules.get(idx), Some(ModuleSlot::Defined(_))) {
            let count = &mut self.module_instantiations[idx];
            *count = count.saturating_add(1);
            Ok(())
        } else {
            Err(SharedMemoryScanError::UnboundedInstantiation {
                kind: "core module",
            })
        }
    }

    /// Count one instantiation of the component in `index`.
    fn instantiate_component(&mut self, index: u32) -> Result<(), SharedMemoryScanError> {
        let idx = index as usize;
        if matches!(self.components.get(idx), Some(ComponentSlot::Defined(_))) {
            let count = &mut self.component_instantiations[idx];
            *count = count.saturating_add(1);
            Ok(())
        } else {
            Err(SharedMemoryScanError::UnboundedInstantiation { kind: "component" })
        }
    }

    /// Declared shared bytes if this component is instantiated once.
    ///
    /// Definitions that were never instantiated count once (over-approximate
    /// by design, see the module docs).
    fn live_shared(&self) -> (u128, u128) {
        let mut min = 0u128;
        let mut max = 0u128;
        for (slot, count) in self.modules.iter().zip(&self.module_instantiations) {
            if let ModuleSlot::Defined(stats) = slot {
                let times = u128::from((*count).max(1));
                min = min.saturating_add(stats.shared_min_bytes.saturating_mul(times));
                max = max.saturating_add(stats.shared_max_bytes.saturating_mul(times));
            }
        }
        for (slot, count) in self.components.iter().zip(&self.component_instantiations) {
            if let ComponentSlot::Defined(stats) = slot {
                let times = u128::from((*count).max(1));
                let (child_min, child_max) = stats.live_shared();
                min = min.saturating_add(child_min.saturating_mul(times));
                max = max.saturating_add(child_max.saturating_mul(times));
            }
        }
        (min, max)
    }
}

/// One open module or component on the scan stack.
#[derive(Debug)]
enum Frame {
    Module {
        /// Index of this module in its parent component's index space, or
        /// `None` for a bare-module artifact.
        parent_slot: Option<usize>,
        stats: ModuleStats,
    },
    Component {
        /// Index of this component in its parent component's index space, or
        /// `None` for the root component.
        parent_slot: Option<usize>,
        stats: ComponentStats,
    },
}

impl Frame {
    fn module(parent_slot: Option<usize>) -> Self {
        Self::Module {
            parent_slot,
            stats: ModuleStats::default(),
        }
    }

    fn component(parent_slot: Option<usize>) -> Self {
        Self::Component {
            parent_slot,
            stats: ComponentStats::default(),
        }
    }

    /// Borrow this frame as a component, or name the offending section.
    const fn as_component(
        &mut self,
        section: &'static str,
    ) -> Result<&mut ComponentStats, SharedMemoryScanError> {
        match self {
            Self::Component { stats, .. } => Ok(stats),
            Self::Module { .. } => Err(SharedMemoryScanError::UnexpectedSection { section }),
        }
    }

    /// Borrow this frame as a core module, or name the offending section.
    const fn as_module(
        &mut self,
        section: &'static str,
    ) -> Result<&mut ModuleStats, SharedMemoryScanError> {
        match self {
            Self::Module { stats, .. } => Ok(stats),
            Self::Component { .. } => Err(SharedMemoryScanError::UnexpectedSection { section }),
        }
    }
}

/// Reject nesting beyond [`MAX_NESTING`] before pushing another frame.
const fn check_nesting(depth: usize) -> Result<(), SharedMemoryScanError> {
    if depth >= MAX_NESTING {
        Err(SharedMemoryScanError::TooDeeplyNested)
    } else {
        Ok(())
    }
}

/// Borrow the enclosing component frame.
fn top_component<'a>(
    frames: &'a mut [Frame],
    section: &'static str,
) -> Result<&'a mut ComponentStats, SharedMemoryScanError> {
    frames
        .last_mut()
        .ok_or(SharedMemoryScanError::UnexpectedSection { section })?
        .as_component(section)
}

/// Borrow the enclosing module frame.
fn top_module<'a>(
    frames: &'a mut [Frame],
    section: &'static str,
) -> Result<&'a mut ModuleStats, SharedMemoryScanError> {
    frames
        .last_mut()
        .ok_or(SharedMemoryScanError::UnexpectedSection { section })?
        .as_module(section)
}

/// Pop the frame closed by a nested `End` and write it into its parent slot.
fn close_frame(frames: &mut Vec<Frame>, totals: &mut Totals) -> Result<(), SharedMemoryScanError> {
    let frame = frames.pop().ok_or(SharedMemoryScanError::Truncated)?;
    let parent = top_component(frames, "end")?;
    match frame {
        Frame::Module {
            parent_slot: Some(slot),
            stats,
        } => {
            totals.note_defined_memories(stats.defined_memories);
            let target = parent
                .modules
                .get_mut(slot)
                .ok_or(SharedMemoryScanError::UnexpectedSection { section: "module" })?;
            *target = ModuleSlot::Defined(stats);
        }
        Frame::Component {
            parent_slot: Some(slot),
            stats,
        } => {
            let target = parent.components.get_mut(slot).ok_or(
                SharedMemoryScanError::UnexpectedSection {
                    section: "component",
                },
            )?;
            *target = ComponentSlot::Defined(stats);
        }
        _ => {
            return Err(SharedMemoryScanError::UnexpectedSection { section: "end" });
        }
    }
    Ok(())
}

/// Size of one memory page for `ty`, in bytes.
pub(super) fn page_size(ty: &MemoryType) -> u128 {
    ty.page_size_log2.map_or(DEFAULT_PAGE_SIZE, |log2| {
        1u128.checked_shl(log2).unwrap_or(u128::MAX)
    })
}

/// Record a memory the module defines.
pub(super) fn record_defined(
    totals: &mut Totals,
    stats: &mut ModuleStats,
    ty: &MemoryType,
) -> Result<(), SharedMemoryScanError> {
    totals.memories = totals.memories.saturating_add(1);
    stats.defined_memories = stats.defined_memories.saturating_add(1);
    if !ty.shared {
        return Ok(());
    }
    totals.shared = totals.shared.saturating_add(1);
    let page = page_size(ty);
    let min = u128::from(ty.initial).saturating_mul(page);
    let maximum = ty
        .maximum
        .ok_or(SharedMemoryScanError::SharedWithoutMaximum)?;
    let max = u128::from(maximum).saturating_mul(page);
    stats.shared_min_bytes = stats.shared_min_bytes.saturating_add(min);
    stats.shared_max_bytes = stats.shared_max_bytes.saturating_add(max);
    Ok(())
}

/// Record a memory the module imports.
///
/// An import aliases a definition elsewhere in the artifact, so it adds no
/// bytes; it is still a memory type the module needs and a shared type the
/// artifact cannot run without threads.
const fn record_import(totals: &mut Totals, ty: &MemoryType) -> Result<(), SharedMemoryScanError> {
    totals.memories = totals.memories.saturating_add(1);
    if !ty.shared {
        return Ok(());
    }
    totals.shared = totals.shared.saturating_add(1);
    totals.imported_shared = totals.imported_shared.saturating_add(1);
    if ty.maximum.is_none() {
        return Err(SharedMemoryScanError::SharedWithoutMaximum);
    }
    Ok(())
}

/// True for every operator in the wasmparser `@threads` proposal group.
const fn is_threads_operator(op: &Operator) -> bool {
    macro_rules! define_match_operator {
        ($( @$proposal:ident $op:ident $({ $($arg:ident: $argty:ty),* })? => $visit:ident ($($ann:tt)*))*) => {
            match op {
                $(
                    Operator::$op $( { $($arg: _),* } )? => {
                        define_match_operator!(impl_one @$proposal)
                    }
                )*
                _ => false,
            }
        };
        (impl_one @threads) => { true };
        (impl_one @$proposal:ident) => { false };
    }
    wasmparser::for_each_operator!(define_match_operator)
}
