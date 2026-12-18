# Cierre de paridad — Frappe «basics»

**Fecha:** 2026-11-30
**Base:** `FerrisFramework@a29d215`, `FerrisCore@cf01c25`,
`FerrisDocs@d69678a` (ramas `feature/desk-solid-2`, `feature/desk-solid-i18n`
y `develop`).
**Referencia:** [`frappe-basics-audit.md`](frappe-basics-audit.md) y sus anexos.

---

## 1. Resultado

| Estado | Filas | % |
|---|---:|---:|
| **Implementado** | **70** | 98,6 % |
| **N/A** | **1** | 1,4 % |
| Parcial | 0 | 0 % |
| Ausente | 0 | 0 % |

**100 % de las features aplicables** (70/70). La única fila N/A es E12
(multi-tenant por puerto): Frappe la usa para servir versiones distintas en
puertos distintos; Ferris fija la versión por sitio (copia del wasm) y resuelve
por `Host`/`--all-sites`, así que el mecanismo no aplica.

La matriz pública actualizada está en
[`FerrisDocs/referencia/paridad-frappe`](https://openferris.github.io/FerrisDocs/referencia/paridad-frappe/).

---

## 2. Qué se cerró, por área

### A. Modelo y metadatos

| Fila | Cambio | Evidencia |
|---|---|---|
| A13 | `Custom Field`/`Property Setter` por DocType se proyectan a la tabla canónica; crear/editar/borrar cambia `effective_meta`. | `ferris-api/src/store/customization_bridge.rs`, tests `store::tests::customization`; probe §3.1 |
| A4 | Evaluador puro compartido; `mandatory_depends_on`/`read_only_depends_on` se aplican al escribir y fallan cerrado. | `ferris-schema/src/rules.rs`, `ferris-document/src/validation/mod.rs`; probe §3.2 |
| A15 | `non_negative`, `no_copy`, `set_only_once`, `collapsible*`, `Image`/`Duration` corregidos. | `validation/mod.rs`, `form/payload.rs`, `fields/{attach,number}.tsx`; probe §3.3 |
| A11 | `show_title_field_in_link` en metadata y picker. | `DoctypeMeta::link_label_field`, `form-picker.ts` |
| A12 | `is_submittable` se exige al enviar. | `write/docstatus.rs` |
| A9/A10 | Virtual DocType y DocField desde apps WASM por `virtual-call`/`virtual-field`; `count` real. | `ferris-wasm/src/plugin/virtual_*.rs`, `ferris-document/src/engine/read.rs`; fixture `probe-virtual` |
| A5 | `Image` lee el campo de `options`, `Duration` es `HH:MM:SS` con segundos canónicos. | `fields/attach.tsx`, `fields/number.tsx`, `form-values.ts` |

### B. Controladores, ORM y scripts

| Fila | Cambio | Evidencia |
|---|---|---|
| B1 | `POST /api/method/run_doc_method` con permiso `Read` y método registrado. | `ferris-api/src/router/methods.rs`, tests `document_routes` |
| B2 | `AfterDelete`; `BeforeInsert` antes de validar; submit ejecuta validate/on_update/on_change; batch delete emite OnTrash/AfterDelete. | `ferris-core/src/hooks/point.rs`, `ferris-document/src/engine/write/*` |
| B4 | `PATCH /api/resource/{doctype}/{name}` como `db_set`, con campos protegidos. | `router/resource.rs`, tests |
| B6 | Client Script con `on/off/abort`, eventos `validate`/`before_save`/`after_save`/`refresh` y eventos de campo/fila (`FormEvent` del Core) con `refresh_field` y `set_field_property` en la vista. | `lib/client-scripts.ts`, `ferris-desk-core/src/form.rs`, `useClientScripts.ts`, tests |
| B7 | `write-disposition.silent` respetado en create/update/delete; `apply-ops` emite hooks post-borrado. | `ferris-wasm/src/host/imports/data.rs`, tests `docstore` |

### C. Usuarios y permisos

| Fila | Cambio | Evidencia |
|---|---|---|
| C2 | `Import`/`Export`/`Email` aplicados; `set_user_permissions` en modelo, API y UI. | `ferris-api/src/data.rs`, `ferris-server/src/router/email.rs`; probe §3.4 |
| C3 | `permlevel > 0` fundido en metadata/política y editable en la matriz. | `ferris-schema/src/registry/stored.rs`, `RolePermissions.tsx` |
| C5 | `platform.can` aplica User Permissions por Link y falla cerrado. | `ferris-wasm/src/host_impl/identity.rs` |
| C6 | `Guest`/`All`/`Administrator`/`Desk User` aplicados; `Administrator` con bypass. | `ferris-core/src/permissions/policy.rs`, `user_store` |
| C7 | `User.allow_modules` filtra módulos/workspaces; `Report.allowed_roles`; `Page` por `DocPerm`. | `desk/modules.rs`, `ferris-report/src/http.rs`, UI |
| C9 | `[auth] password_min_score` y `GET /api/auth/password-policy`; tarjeta en Seguridad. | `ferris-auth/src/password.rs`, `PasswordPolicyCard.tsx` |
| C11 | LDAP real: bind directo/servicio, TLS/StartTLS, timeout, fallback local opcional. | `ferris-integrations/src/runtime/ldap/transport.rs`, `ferris-auth/src/login/external.rs` |

### D. Desk

| Fila | Cambio | Evidencia |
|---|---|---|
| D1 | Paginación navegable, tamaño, búsqueda server-side y bulk edit multi-campo. | `ListPage`, `ListToolbar`, `ListTable`, `ferris-desk-core/src/list` |
| D2/D8 | Email mínimo en el formulario y timeline, con referencia y adjuntos. | `EmailDialog.tsx`, `router/email.rs`, `activity.rs` |
| D4/D6 | Tree move/delete y Gantt con edición de fechas y reversión. | `TreeDialogs.tsx`, `GanttBoard.tsx`, `GanttDialogs.tsx` |
| D5 | Report Builder con `group_by`/`aggregates`, edición y export CSV/JSON. | `aggregate.rs`, `ReportBuilderDialog.tsx` |
| D9 | Búsqueda global con documentos, páginas, informes y comandos. | `desk/search.rs`, `search-dialog.tsx` |
| D13 | Bulk delete server-side (`POST /api/data/bulk-delete/{doctype}`) y gate por `delete`. | `data.rs`, `effects/list.ts`; probe §3.5 |
| D14 | Export filtrado CSV/JSON desde la UI. | `list-export.ts`, `data.rs` |
| D15 | `next_condition` evaluado sin `eval`; bloquea el avance si falla. | `FormTour.tsx`, `rules.rs` |
| D3/D7/D10/D11/D12 | Ya estaban implementados; sin regresión. | Tests de Desk |

### E. Plataforma

| Fila | Cambio | Evidencia |
|---|---|---|
| E3 | Email con `reference_doctype`/`reference_name` y adjuntos; `Communication` bajo el documento. | `ferris-email`, `router/email.rs` |
| E5/E6 | `common_site_config.json` leído; precedencia entorno > sitio > común > default; claves arbitrarias/`extra_config`; `X-Frappe-Site-Name`; `currentsite.txt`. | `ferris-core/src/site/*`, `ferris-cli/src/commands/site/*` |
| E8/E11/E13 | `logs/` y `Procfile` en `ferris init`; `doctor` los valida; `deploy --target binary` genera nginx/supervisor. | `commands/init.rs`, `doctor`, `deploy.rs` |
| E9 | `/private/files/<path>` con ACL y `/backups/<backup>/<artifact>` solo admin. | `ferris-files/src/http/private.rs`, `router/backups.rs` |
| E10 | ETag/`304`/`Cache-Control` para assets de app; el bundling es de la app. | `plugin_http.rs` |
| E14 | Caché de texto por app (`cache.*`, TTL/topes) en memoria. | `ferris-wasm/src/host/cache.rs` |
| E15 | SMS por `events.notify("sms", …)` con webhook y `SMS Log`. | `host_impl/sms.rs`, `doctypes` |
| E7/E18 | Equivalencias declaradas: `ferris new/build/app/site install-app`, WIT/Rhai/migraciones; no `hooks.py`/`virtualenv`. | Docs y CLI |

### F. APIs públicas y documentación

| Fila | Cambio | Evidencia |
|---|---|---|
| F1/F2 | REST completo (incluye `PATCH`, `run_doc_method`, bulk/import/export) y 14/14 `data`. | `ferris-api/src/router/routes.rs`, `ferris.wit` |
| F3 | `cache.*`, SMS en `events.notify`, virtuales por `handle-request`, `descriptor` completo. | `ferris.wit`, host |
| F4 | Todas las verticales implementan `Module`; email monta sus rutas; registry único. | `router/modules.rs`, `ferris-email/src/module.rs` |
| F5 | FerrisDocs corregida; 0 enlaces rotos y sin afirmaciones falsas de la auditoría. | `docs/audits/frappe-basics/F-docs.md`, build del sitio |

---

## 3. Verificación ejecutada

### 3.1–3.5 Probes sobre el binario final

Bench SQLite nuevo en `/tmp/opencode/audit-bench-final`, servidor en
`127.0.0.1:8032`, binario construido con `--features full`.

| Probe | Resultado |
|---|---|
| `POST /api/resource/Custom Field` → `GET /api/doctype/meta/Role` | **201** y `audit_cf` **presente** (antes no aparecía) |
| `POST /api/resource/Role` sin `description` con `mandatory_depends_on` | **400** `required field missing: Description` (antes 201) |
| Export con `export=false` | **403** (antes 200) |
| Import con `import=false` | **403** `permission denied: import` (antes 200) |
| `POST /api/data/bulk-delete/Role` con 2 nombres | **200**, `deleted` con los 2 y `errors: []` |
| `POST /api/method/search.query` | **200**, método base invocable |
| `ferris init` | crea `logs/` y `Procfile` |

### 3.6 Suites

| Suite | Comando | Resultado |
|---|---|---|
| Rust Core + Framework | `cargo test --workspace -j 2 -- --test-threads=1` (ambos) | **exit 0; 2584 pruebas/doctests, 0 fallos** |
| Desk typecheck | `bun run typecheck` | **OK** |
| Desk tests | `bun run test` | **61 archivos / 591 pruebas, 0 fallos** |
| Desk i18n | `bun scripts/i18n-audit.mjs` | **OK** (3564 claves en/es, 1484 usadas) |
| FerrisDocs | `npm run check` / `npm run build` | **0 errores/0 warnings; 229 páginas** |
| Gates | `cargo fmt --all -- --check`, `check-cli`, matriz `api`/`full` | **OK** |
| Build CLI | `cargo build -p ferris-cli --features full` | **OK** |

### 3.7 FerrisDocs

La página de paridad marca **70 Implementado + 1 N/A**; se corrigieron las 22
discrepancias de `F-docs.md` (6 falsas, 16 inexactas). La comprobación de enlaces
internos da **0 rotos**.

---

## 4. Equivalencias y límites declarados (no gaps de core)

- **B5 (anotaciones de tipo):** Ferris no tiene controladores Python; el
  equivalente son los bindings `ts-rs` y `ferris generate typescript`. El
  generador cubre los DocTypes compilados en el proceso CLI; un DocType de
  runtime usa el formulario genérico y el contrato dinámico. Se documenta como
  equivalente, no como anotación Python.
- **E7 (apps):** `ferris new/build/app/site install-app`, descriptor WIT, Rhai y
  `customizations/` sustituyen `hooks.py`/`modules.txt`/`patches.txt`. No hay
  `templates/`/`www/` porque las páginas son HTML/JS/CSS y el CMS es un DocType.
- **E10 (bundling):** el host sirve assets con ETag/cache; el bundling es
  responsabilidad de la app (Vite/Bun/esbuild), no del servidor.
- **E11 (bench):** no hay `virtualenv` ni Redis propio; el binario usa
  Postgres/Redis externos y `ferris init` crea el layout.
- **E14 (cache):** es memoria por proceso, no Redis; no se comparte entre
  réplicas ni sobrevive a reinicio.
- **Print/Email/Portal:** Print no tiene builder, Email no tiene inbox/composer y
  Portal no tiene editor visual. Son **superficies de app WASM**; el core expone
  el motor y los métodos. Esto es decisión de producto, no una feature a medias.
- **E12:** N/A; se explica arriba.

---

## 5. Compatibilidad / notas de migración

- Un `Image` deja de guardar valor propio (semántica Frappe: muestra el campo de
  `options`); revisar datos antiguos si los hubiera.
- `Desk User` se añade automáticamente a los `SystemUser`; un test de invitación
  y otro de sesión se ajustaron a la nueva regla.
- `Custom Field`/`Property Setter` siguen escribiendo la tabla canónica; el
  DocType es la superficie editable. Las filas canónicas antiguas se conservan.
- `common_site_config.json` ahora se lee: un valor común puede cambiar el
  comportamiento de sitios existentes; la precedencia es entorno > sitio >
  común > default.
- La caché de apps es efímera; una app no debe usarla para datos durables.
- LDAP es fail-closed por defecto: si se habilita y el directorio rechaza, no cae
  a la contraseña local salvo `allow_local_fallback = 1`.

---

## 6. Conclusión

El core de Ferris implementa las funciones de Frappe «basics» que aplican a su
arquitectura: DocTypes/metadatos, campos, naming, virtuales, hooks, permisos,
Desk, informes, sitios, apps, assets, jobs, email, print, SMS, caché y APIs
públicas REST/WIT. Las únicas diferencias son mecanismos específicos de Python o
de la operación de Frappe (bench/virtualenv/puerto), cubiertos por equivalentes
declarados, y las superficies visuales que el producto deja a apps WASM.

**70/70 features aplicables cerradas.**
