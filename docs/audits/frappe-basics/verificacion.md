> **Verificación de la auditoría base** (antes de las correcciones). Los probes de cierre y la matriz final están en [`../parity-closure.md`](../parity-closure.md).

# Verificación ejecutada

**Fecha:** 2026-11-30
**Base:** `FerrisFramework@fb5ecd8`
**Entorno Rust:** contenedor `rust_env` (Rust 1.100.0, Cargo 1.100.0).
**Entorno Desk:** `rust_env` (Bun 1.4.5).
**Bench de probes:** `/tmp/opencode/audit-bench` (SQLite, sitio `audit`, puerto 8031).

> El contenedor `ferris-build` ya no existía al ejecutar esta auditoría; se usó
> `rust_env`, que tiene el mismo toolchain 1.100.0 y los targets wasm. No se
> ejecutó nada con el toolchain del host.

## 1. Suite Rust

```bash
podman exec rust_env bash -lc \
  'cd /home/stvll/environments/rust/ferris/FerrisFramework && \
   cargo test --workspace -j 2 -- --test-threads=1'
```

Resultado: **exit 0**. 52 bloques `test result: ok`, **1198 pruebas/doctests**,
0 fallos, 0 ignorados. El log completo quedó en
`/tmp/opencode/audit/workspace-tests.log`.

Advertencia no bloqueante: `ferris-core` genera 1 warning
(`async_fn_in_trait` en `hooks/registry.rs`), preexistente.

## 2. Suite del Desk

```bash
podman exec rust_env bash -lc \
  'cd /home/stvll/environments/rust/ferris/FerrisFramework/ferris-desk-web && \
   bun run typecheck && bun run test'
```

Resultado:

- `tsc --noEmit`: **OK**.
- Vitest: **55 archivos, 526 pruebas, 0 fallos**.
- No se ejecutó `bun run build` en esta auditoría; el build no es necesario para
  verificar los hallazgos y el árbol ya tenía un build reciente.

## 3. Bench y probes HTTP

Creación:

```bash
ferris init /tmp/opencode/audit-bench
cd /tmp/opencode/audit-bench
ferris site new audit --db-type sqlite \
  --admin-email admin@audit.local --admin-password '<audit-password>'
ferris serve --site audit --host 127.0.0.1 --port 8031 --api --web
```

### 3.1 Custom Field por DocType (A13)

```http
POST /api/resource/Custom%20Field
{"dt":"Role","label":"Audit CF","fieldname":"audit_cf","fieldtype":"Data"}
→ 201

GET /api/doctype/meta/Role
→ audit_cf NO aparece
```

```http
POST /api/customization/Role/fields
{"fieldname":"audit_cf2","label":"Audit CF 2","fieldtype":"Data"}
→ 201

GET /api/doctype/meta/Role
→ audit_cf2 SÍ aparece
```

**Conclusión:** el DocType `Custom Field` escribe en una tabla que el motor no
lee; solo la API de customización tiene efecto.

### 3.2 `mandatory_depends_on` (A4)

```http
POST /api/customization/Role/properties
{"fieldname":"description","property":"mandatory_depends_on",
 "value":"doc.role_name != \"\""}
→ 201

GET /api/doctype/meta/Role
→ description.mandatory_depends_on = "doc.role_name != \"\""

POST /api/resource/Role
{"role_name":"Audit Mandatory Bypass"}
→ 201, sin description
```

**Conclusión:** la regla se publica en metadata y el Desk la evalúa, pero el
servidor no la aplica.

### 3.3 `non_negative` (A15)

```http
POST /api/customization/DocPerm/properties
{"fieldname":"permlevel","property":"non_negative","value":"1"}
→ 201

POST /api/resource/DocPerm
{"doc_type":"Role","role":"Auditor","permlevel":-1,"read":true}
→ 201
```

**Conclusión:** `non_negative` no tiene validador.

### 3.4 `Export`/`Import` (C2)

Usuario `auditor@audit.local` con rol `Auditor`; `DocPerm` sobre `Role` con
`read=true`, `export=false`, `import=false`, `create=true`.

```http
GET /api/data/export/Role?format=csv
→ 200, CSV con filas

POST /api/data/import/Role
{"rows":[{"role_name":"ImportedByAuditor"}]}
→ 200 {"inserted":1,"updated":0,"errors":[]}
```

**Conclusión:** los flags `Export`/`Import` no se consultan.

## 4. Lo que no se ejecutó

- E2E de navegador (layout, diálogos, móvil, drag/drop).
- OAuth/LDAP/IMAP contra proveedores reales.
- Un `Print Format` concreto contra datos reales (solo tests del vertical).
- Un guest WASM compilado contra el host (los límites WIT se auditaron por
  contrato y por `wit_parses.rs`).
- DDL en PostgreSQL/MySQL (los probes usan SQLite).
- `bun run build` del Desk.
