# Architecture audit — fragmentation and crate boundaries

Status: **complete** (audit + plan only; no production code was changed in this
phase).

Start here:

| Document | What it is |
|---|---|
| [`00-executive-report.md`](00-executive-report.md) | Verdict, numbers, the 17 P0 findings, method and limits. |
| [`01-fragmentation-map.md`](01-fragmentation-map.md) | Every duplicated or scattered responsibility, with evidence. |
| [`02-target-architecture.md`](02-target-architecture.md) | The target: crate-as-world, published APIs, the initialization seam. |
| [`03-refactor-plan.md`](03-refactor-plan.md) | Seven waves with contracts, order and gates. |
| [`04-coverage.md`](04-coverage.md) | Proof that every file was read, and the index of the 60 reports. |

This directory holds a line-by-line architectural audit of the three Ferris
repositories:

| Repository | Path | In scope |
|---|---|---|
| FerrisFramework | `/home/stvll/environments/rust/ferris/FerrisFramework` | every Rust file, except the Desk world |
| FerrisCore | `/home/stvll/environments/rust/ferris/FerrisCore` | every Rust file, except the web UI crates |
| FerrisDocs | `/home/stvll/environments/rust/ferris/FerrisDocs` | every content page and the site code |

**Out of scope** (the "Desk world"): `ferris-desk-web`, `ferris-desk-core`,
`ferris-desk-ports`, `ferris-desk-wasm`, and in Core `ferris-web-ui` and
`ferris-web-shared`. `vendor/`, `target/`, `benchmarks/`, `pkg/` and generated
assets are excluded too. They are listed here so the exclusion is explicit, not
accidental.

## 1. Target architecture (the yardstick)

The owner's target for this codebase:

1. **A crate is a world.** Each crate owns its data, its rules and its runtime.
   Its `lib.rs` publishes a small, deliberate API; everything else is private.
   No other crate reaches into its internals (`pub` hidden behind `#[doc(hidden)]`,
   `pub(crate)` leaks, re-exported third-party types, or "utility" modules used
   across crates).
2. **Crates talk through published APIs.** A dependency edge is a contract:
   `ferris-server` (the composition root) publishes the seams and initializes
   verticals, so `ferris-jobs` gets its workers from the server instead of
   reaching for the database, the queue and the scheduler itself. Verticals do
   not depend on each other sideways when the server can compose them.
3. **Responsibilities are fully separated.** One crate, one reason to exist.
   Two crates must not both own the same concept (a route table, a permission
   check, a schema rule, a job record, an error type, a config loader).
4. **Large things are fragmented deliberately.** A module with children is a
   folder: `Name/mod.rs` plus one file per fragment. A leaf module stays
   `Name.rs`. The mixed pattern `Name.rs` + `Name/` (Rust 2018 style) is
   forbidden because it hides where a module lives. "Large" is a judgment
   call: a 600+ line file with several unrelated concerns must be split.
5. **The contract in `AGENTS.md` is load-bearing.** Findings that contradict it
   are findings against the code, not against the contract; findings that show
   the contract is silent or wrong are reported as such.

## 2. Module layout rule (exact)

- `foo/mod.rs` + `foo/bar.rs` when `foo` has submodules.
- `foo.rs` when `foo` is a leaf with no submodules.
- Never both `foo.rs` and `foo/` in the same parent directory.
- `mod.rs` declares only its children and the module's public surface; logic
  lives in the fragment files.
- New code follows the rule; existing violations are reported with a proposed
  move, not fixed during the audit.

## 3. Severity

| Level | Meaning |
|---|---|
| **P0** | Architectural break: layering violation that makes a crate not a world, duplicated source of truth for a core concept, or a change that cannot be made without touching 3+ crates. |
| **P1** | Serious coupling or fragmentation: cross-crate reach-in, circular conceptual dependency, 600+ line god file, two owners for one responsibility. |
| **P2** | Local debt: mixed `mod.rs` layout, duplicated helper, dead public surface, inconsistent error path, missing test for a real branch. |
| **P3** | Cosmetic or naming: misleading name, stale comment, doc drift, file that should be split but is harmless today. |

## 4. Fronts (coverage is exhaustive and non-overlapping)

60 fronts cover 1,073 Rust files (286,311 lines) plus 255 Docs files. Every file
is assigned to exactly one front; the assignment is generated from a per-file
manifest and verified by a script, and each report ends with a `## Coverage`
checklist containing every file of its front.

The full index (front, file count, line count, report link) is in
[`04-coverage.md`](04-coverage.md). Summary by repository:

| Repository | Fronts | Files | Lines |
|---|---:|---:|---:|
| FerrisCore | 24 | 511 | 136,488 |
| FerrisFramework | 27 | 562 | 149,823 |
| FerrisDocs | 9 | 255 | 46,890 |
| **Total** | **60** | **1,328** | **333,201** |

## 5. Report template (mandatory)

```markdown
# <crate>/<slice> — architecture audit

## 1. Scope
What the slice does, file count, LOC, and how it is wired into the workspace.

## 2. Published API surface
Types, traits, functions, routes and errors this slice publishes. For each,
who consumes it (crate + file:line found by grep).

## 3. Internal structure map
Module tree with sizes, and what each fragment holds.

## 4. Findings
| ID | Sev | Type | Evidence (file:line) | Problem | Why it breaks the target | Fix |
...

Types: fragmentation, layering, coupling, duplication, dead-code, error-handling,
test-gap, docs-drift, naming, unsafe, contract-drift.

**Every P0 and P1 finding MUST carry a verbatim quote of the cited source
line(s)** in the same bullet as its evidence, with the quote on the next line:

```
- **F3 [P1] title** — `FerrisCore/ferris-core/src/x.rs:120`
  Quote: `exact text copied from that line, no paraphrase`
  Why: ...
```

The quote is machine-checked against the file at that line. A finding whose
quote does not appear there is rejected and the front is re-audited. P2/P3
findings cite `file:line` and add a quote when the claim is surprising.

## 5. Duplication and overlapping ownership
Concrete pairs: `file:line` owns X, `other:line` also owns X.

## 6. Proposed target structure
The module tree this slice should have, with the moves and the visibility
changes. No code, just the plan.

## 7. Risks and open questions
What cannot be decided inside this slice.

## 8. Coverage
- [x] /abs/path/file.rs
...
```

## 6. Evidence rules

- Every claim cites `file:line` actually read. No invented APIs: read the
  trait, the impl and the call site.
- A negative claim ("nothing uses this") quotes the `grep -rn` command and its
  (empty) result.
- Compilation is evidence only for compile-level claims. Tests are **not** run
  in this phase.
- "Not verified" is a valid result and must be written down.

## 7. Resource rules for audit agents

- Read-only on code. The only file an agent writes is its own report (and its
  own notes under `/tmp/opencode/audit/notes/`).
- No `git` writes, no `cargo clean`, no dependency installs, no servers, no
  test suites, no `make`, no `bun`.
- At most one `docker compose run --rm ferris cargo check -p <crate>` per
  agent, only if compile evidence is needed; it may block on the shared cargo
  lock.
- Never run a workspace-wide build.

## 8. Coverage verification

The orchestrator diffs the union of all `## Coverage` checklists against the
manifest. Files not covered are re-dispatched to a narrow front; a report whose
checklist is incomplete is not accepted.

## 9. Deliverables produced by the orchestrator at the end

- `00-executive-report.md` — verdict, numbers, top findings.
- `01-fragmentation-map.md` — where responsibilities are scattered.
- `02-target-architecture.md` — crate-by-crate target, published APIs, seams.
- `03-refactor-plan.md` — waves with contracts, order, gates.
- `04-coverage.md` — the manifest cross-check.
