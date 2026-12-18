# Audits

| Audit | Date | Report |
|---|---|---|
| Frappe Framework "basics" features in Ferris | 2026-11-30 | [`frappe-basics-audit.md`](frappe-basics-audit.md) |
| Gap closure and final matrix | 2026-11-30 | [`parity-closure.md`](parity-closure.md) |
| WIT contract review (expansion, performance, ergonomics) | 2026-11-30 | [`wit-audit.md`](wit-audit.md) |
| Architecture: fragmentation and crate boundaries (60 slices, 1,073 files) | 2026-12-11 | [`arquitectura/`](arquitectura/README.md) |

The architecture audit covers FerrisFramework, FerrisCore and FerrisDocs (except
the Desk world) and produces an executive report, a fragmentation map, the target
architecture, a wave-by-wave refactor plan and the coverage proof. Start at
[`arquitectura/00-executive-report.md`](arquitectura/00-executive-report.md); the
executed work and its evidence are in
[`arquitectura/PROGRESS.md`](arquitectura/PROGRESS.md).

The main report includes the verdict, the matrix of 71 features, the native/WASM
public APIs, findings by severity and the verification that ran. The closure
record documents what was fixed, the final matrix (70 Implemented + 1 N/A) and
the tests. The appendix with the full evidence is in
[`frappe-basics/`](frappe-basics/).
