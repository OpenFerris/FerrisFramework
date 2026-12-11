# Auditorías

| Auditoría | Fecha | Informe |
|---|---|---|
| Features de Frappe Framework «basics» en Ferris | 2026-11-30 | [`frappe-basics-audit.md`](frappe-basics-audit.md) |
| Cierre de los gaps y matriz final | 2026-11-30 | [`parity-closure.md`](parity-closure.md) |
| Revisión del contrato WIT (expansión, rendimiento, ergonomía) | 2026-11-30 | [`wit-audit.md`](wit-audit.md) |
| Arquitectura: fragmentación y fronteras de crate (60 frentes, 1.073 archivos) | 2026-12-11 | [`arquitectura/`](arquitectura/README.md) |

La auditoría de arquitectura cubre FerrisFramework, FerrisCore y FerrisDocs
(salvo el mundo Desk) y produce un informe ejecutivo, un mapa de fragmentación,
la arquitectura objetivo, un plan de refactor por olas y la prueba de cobertura.
Empieza por [`arquitectura/00-executive-report.md`](arquitectura/00-executive-report.md).

El informe principal incluye el veredicto, la matriz de 71 features, las APIs
públicas nativas/WASM, los hallazgos por severidad y la verificación ejecutada.
El acta de cierre documenta qué se corrigió, la matriz final (70 Implementado +
1 N/A) y las pruebas. Los anexos con la evidencia completa están en
[`frappe-basics/`](frappe-basics/).
