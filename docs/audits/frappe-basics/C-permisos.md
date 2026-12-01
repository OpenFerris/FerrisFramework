# Auditoría C — Usuarios y permisos (Frappe «basics» vs Ferris)

Alcance: IDs **C1–C12** del checklist. Solo lectura: **no se modificó el repositorio**.
Fuentes: `/tmp/opencode/audit/checklist.md`, `/tmp/opencode/frappe-basics/users-and-permissions.md`,
`/home/stvll/environments/rust/ferris/FerrisCore` y
`/home/stvll/environments/rust/ferris/FerrisFramework`.

No se ejecutó `cargo` ni la suite: la regla del repo prohíbe compilar en el host y
esta auditoría no debía tocar el contenedor. Todo lo que sigue es lectura de código;
las pruebas se citan, no se ejecutaron.

## Resumen

**6 Implementado · 6 Parcial · 0 Ausente.**

| Veredicto | IDs |
|---|---|
| Implementado | C1, C4, C5, C8, C10, C12 |
| Parcial | C2, C3, C6, C7, C9, C11 |
| Ausente | — |

El motor de autorización es real y único (`ferris_core::permissions::check_permission`,
`FerrisCore/ferris-core/src/permissions/permission.rs:398-450`), y lo aplican tanto el
motor de documentos (REST + WASM) como el motor de informes e impresión. Pero la
superficie **no es paritaria** con Frappe:

- De los 15 flags de Frappe, Ferris modela **13**. Falta `set_user_permissions`;
  `email`, `import` y `export` existen en el modelo y en la política pero **ningún
  punto de escritura/lectura los consulta**. `report` solo se aplica a los `Report`
  guardados, no a la vista de informe de una colección.
- `permlevel` sí se aplica a campos en lectura y escritura, pero el **Role
  Permission Manager no puede editar niveles > 0**, y una fila `DocPerm` de nivel > 0
  escrita por esa vía **no llega a la comprobación de campo**.
- No hay `Allow Modules` ni herramienta de permisos de Page/Report. `Module Profile`
  existe como DocType y no se usa.
- De los roles automáticos, solo `All` está implementado como `Principal::everyone`.
  `Guest` existe como usuario anónimo, `Administrator` no es un rol especial del
  motor y `Desk User` **no se asigna nunca**.
- La política de contraseñas valida longitud y clases, pero no hay *score* (zxcvbn
  ni equivalente). Throttling, hashing, cookie/CSRF/expiración/revocación sí están.

## Matriz

| ID | Feature | Veredicto | Evidencia | API nativa | API WASM | Cableado | Pruebas | Docs | Notas |
|---|---|---|---|---|---|---|---|---|---|
| **C1** | User y Role | **Implementado** | `User` y `Role` son DocTypes: `FerrisCore/ferris-auth/src/doctypes/user.rs:9-251`, `doctypes/role.rs:9-30`. La autorización lee `User.roles` (JSON), no `Has Role`: `user.rs:47-51`, `ferris-core/src/user.rs:148-155`, `ferris-auth/src/user_store/mod.rs:124-146`. `Has Role` es child table de `Workspace` y **no** fuente de autorización: `doctypes/has_role.rs:9-16` | `GET/POST/PUT/DELETE /api/resource/{User,Role}` (`ferris-api/src/router/routes.rs:128-133`); alta de usuario por `UserStore::create` (`user_store/mod.rs:337-371`) | `data.list-docs/get-docs/write-doc` sobre `User`/`Role` (`ferris-wasm/wit/ferris.wit:451-467`), con motor y usuario actual (`host_impl/context.rs:89-100`) | Formulario/listado genérico del Desk; roles multi-select en el campo `User.roles`; `Settings → Users` (`ferris-auth/src/workspaces.rs`) | `user_store/tests.rs`, `doctypes/tests.rs`, `ferris-core/src/user.rs:290-320` | `referencia/doctypes-incluidos.md:70-82`; `referencia/paridad-frappe.md:106-108` | `Role.desk_access` y `Role.disabled` se declaran (`role.rs:19-27`) pero **no se aplican** en ningún sitio (`grep -rn "desk_access"` solo devuelve la declaración). `Role` es catálogo; la pertenencia real está duplicada en `User.roles` |
| **C2** | Permisos por DocType y 15 flags | **Parcial** | Modelo de 13 flags: `PermissionRule` (`ferris-core/src/permissions/permission.rs:130-155`), `DocPermRow` (`ferris-auth/src/docperm.rs:62-81`), DocType `DocPerm` (`ferris-auth/src/doctypes/docperm.rs:51-84`). Aplicación: `check_permission` (`permission.rs:398-450`), `read_scope` (`:463-481`), motor de documentos (`ferris-document/src/engine/support/perm.rs:433-460`). Ver tabla de flags abajo | Rutas: resource `routes.rs:128-166`, submit/cancel/amend `:146-148`, import/export/bulk `:156-158`, share `:312-318`, print `ferris-print/src/http/mod.rs:153-162`, report `ferris-report/src/http.rs:434-440`, email `ferris-server/src/router/build.rs:551-566` | `data.*` y `data.set-docstatus` respetan read/write/create/delete/submit/cancel/amend (`host_impl/docstore.rs:1-120, 411-441`); `platform.can` responde por cualquier acción (`ferris-wasm/src/host/imports/platform.rs:28-34`) pero no ejecuta report/print/email/import/export | Desk: create/delete por affordance (`lib/list-meta.ts:440-478`); Print (`lib/print.ts:222-233`); Report (`lib/query-report.ts:365`); Import/Export gateados por `allow_import`/`allow_export` del DocType, **no** por el flag del rol (`pages/ListPage.tsx:134-170`, `lib/list-meta.ts:55-58, 206-207`) | `ferris-document/src/engine/tests/permissions.rs:32-162` (owner matrix), `:580` (user permission); print `ferris-print/src/http/tests.rs:104, 291`; report `ferris-report/src/http.rs:769` (prueba `Read`, **no** el flag `report`); shares `ferris-api/src/collab.rs:295-360`; authz `ferris-api/src/authz/tests/install.rs:192-217` (solo prueba que `allow_import=false` retira el derecho de la política) | `conceptos/permisos.md:15-44`; `api/errores-y-permisos.md:57-64` promete los 13 derechos evaluados | **No hay prueba de import/export/email por flag.** Ver tabla C2 |
| **C3** | Permission Level / permlevel | **Parcial** | Campo `permlevel` en `FieldMeta`; comprobación `has_permlevel_access` (`permission.rs:285-299`); lectura `field_read_allowed` + `redact_read` (`support/perm.rs:83, 185-230`); escritura `apply_field_permissions_write` (`:102-163`); listas pasan por `virtual_read` → `redact_read` (`support/virtual_fields.rs:142-170`, `engine/read.rs:662-670`); versiones filtran por permlevel (`ferris-api/src/router/versions.rs:369-380`) | El nivel se gestiona por `POST /api/authz/role-permissions` (`router/routes.rs:347-354`) y CLI (`ferris-cli/src/commands/role_permissions.rs:43-71`), pero el Desk **solo edita nivel 0** (`components/settings/RolePermissions.tsx:9-12`); `/api/doctype/meta` publica las reglas | El motor redacta/descarta campos por permlevel también en `data.*` y `platform.can` no evalúa campos | Role Permission Manager (solo nivel 0); no hay UI de permlevel en el constructor de DocTypes | `ferris-core/src/permissions/tests.rs:16-52`; `ferris-document/src/engine/tests/fields.rs:545-640`; `ferris-api/src/router/tests/versions.rs:164-208` | `conceptos/permisos.md:126-150`; `api/errores-y-permisos.md:95-110` | **Fallo de coherencia:** la comprobación de campo usa `meta.permissions`, que es la declaración + `Custom DocPerm` (`ferris-schema/src/registry/stored.rs:223-225`, `ferris-schema/src/custom_docperm.rs:104-108`). Las filas que escribe el Role Permission Manager van a `tabDocPerm` (`ferris-auth/src/docperm.rs:273-292`) y `doc_type_policy` las **descarta** por `permlevel != 0` (`ferris-core/src/permissions/policy.rs:222-230`). Consecuencia: un nivel > 0 creado por el Manager no restringe nada. Solo funciona declarado en Rust o como `Custom DocPerm` |
| **C4** | Role Permission Manager | **Implementado** | `DocPermStore` persiste y reinstala la política (`ferris-auth/src/docperm.rs:195-330`); API admin (`ferris-api/src/router/role_permissions.rs:18-35`); UI real con matriz de 13 derechos + `if_owner` (`components/settings/RolePermissions.tsx:1-169, 329-390`) y estado puro probado (`components/settings/permissions-model.ts:15-117`) | `GET/POST /api/authz/role-permissions`; `DELETE /api/authz/role-permissions/{doctype}/{role}` (`router/routes.rs:347-354`); CLI `ferris role-permissions list/set/delete` (`ferris-cli/src/commands/role_permissions.rs:17-100`) | No hay operación WIT de administración de permisos | `Settings → Permissions` (`components/settings/tabs.ts:40-42`, `PermissionsSection.tsx:20-51`); gate visual + servidor `is_permissions_admin` (`role_permissions.rs:25-31`) | `ferris-api/src/router/tests/role_permissions.rs:10-174`; `ferris-auth/src/docperm.rs:332-423` | `api/errores-y-permisos.md:113-127`; `referencia/paridad-frappe.md:109`; `cli/role-permissions.md` | Es UI real, no el DocType genérico. Limitaciones: **no** edita `permlevel > 0` y **no** ofrece `set_user_permissions`. El `DocPerm` que escribe sí participa en la política de documento (read/write/create/…), pero no en la de campo (ver C3) |
| **C5** | User Permissions por Link | **Implementado** | Regla y puerto síncrono: `ferris-core/src/permissions/user_permission.rs:44-239`; snapshot + refresco: `ferris-auth/src/user_permission.rs:1-200`; aplicación por Link en lectura/escritura/borrado: `ferris-document/src/engine/support/perm.rs:241-405`, `engine/read.rs:636`, `write/update.rs:84,201`, `write/delete.rs:162`; `read_scope` fuerza `PerRow` (`permission.rs:463-475`) | `GET/POST/DELETE /api/authz/user-permissions` (`router/routes.rs:359-364`, `router/user_permissions.rs:1-375`); DocType `User Permission` con lista/formulario genéricos | `docstore` aplica las reglas en list/get/write/delete (motor); `platform.can` **solo** aplica la denegación por nombre del propio DocType (`permission.rs:408-410` + `user_permission.rs:226-239`), no la restricción por Link de otro DocType | `Settings → Permissions` enlaza al listado/formulario del DocType (`components/settings/PermissionsSection.tsx:1-10, 54-70`), decisión ADR 0009 (sin segundo editor) | `ferris-auth/src/user_permission/tests.rs:61-200`; `ferris-document/src/engine/tests/permissions.rs:580-640`; `ferris-api/src/router/tests/user_permissions.rs:43-354` | `referencia/paridad-frappe.md:32, 108`; `configuracion/autenticacion.md:309`; `operaciones/seguridad.md:75` | Aplicación en list/get/update/delete y en el `DocStore` del host WASM. **Salvedad WASM:** `platform.can(doctype, "read", name)` de un DocType restringido por un Link a otro (`Sales Order` limitado por `Customer`) devuelve `true`, porque `value_denied_by_user_permissions` solo compara `rule.allow == doctype`; la escritura/lectura real sí se deniega |
| **C6** | Roles automáticos Guest/All/Administrator/Desk User | **Parcial** | `All` → `Principal::everyone()` (`ferris-core/src/permissions/policy.rs:296-306`), añadido a toda comprobación (`engine.rs:296-320`, `principal_matches` `:415-418`). `Guest` solo como usuario anónimo reportado (`ferris-core/src/user.rs:116-128`) y en `to_user_context` (`host_impl/context.rs:104-118`); **ningún camino de autorización de producción pasa ese usuario al motor**: el `ctx()` WASM deja `user = None` (`context.rs:89-100`) y los contextos públicos usan `allow_anonymous` (`support/perm.rs:433-450`). `STANDARD_ROLES` incluye los cuatro (`permission.rs:238-245`), pero es solo catálogo | Sin endpoint propio: se materializa en el motor | `platform.current-user` devuelve un `User::guest` con rol `Guest` cuando no hay sesión (`ferris-wasm/src/host/imports/platform.rs:20-26`, `host_impl/context.rs:104-118`) | No hay asignación automática: el login guarda `User.roles` tal cual (`user_store/mod.rs:337-371`) | `ferris-core/src/permissions/tests.rs:54-64` (`All`), `:331-340` (catálogo), `:397-405` (principals) | `apps/distribution.md:148-155` (ver contradicción); no hay página de roles automáticos | **`Desk User` no se asigna en ningún sitio**: `grep -rn "Desk User" FerrisCore FerrisFramework` solo aparece en tests/fixtures de workspaces. `Administrator` no tiene bypass en el motor (solo `System Manager`: `permission.rs:223, 399`); el admin de desarrollo se siembra con `System Manager` (`ferris-cli/src/commands/dev/seed.rs:13-17`) y `ensure_admin` no añade roles (`user_store/mod.rs:379-418`). **`Guest` no autoriza nada**: el rol existe en `User::guest()`, pero ningún `EngineContext` de producción se construye con ese usuario; los caminos anónimos son `allow_anonymous` (sin consultar el motor) o denegación directa (`support/perm.rs:433-450`). El comentario del motor dice que `Everyone` = autenticados (`engine.rs:291-295`) |
| **C7** | Restricción de módulos y permisos de Page/Report | **Parcial** | `Module Profile` existe (`doctypes/module_profile.rs:9-20`) y `User` **no tiene** `allow_modules`. `Page` y `Report` se declaran, ambos solo `system_manager` (`ferris-schema/src/doctypes/views.rs:12-48, 391-412`). Visibilidad de workspaces por rol/usuario: `workspace_store::visible_to` y `desk/layout.rs:54-77` | `/api/modules` (`router/routes.rs:197`), `/api/workspaces` (`:246`), lista de Reports vía `ferris-report/src/http.rs:189-211` | Sin equivalente WIT | Sidebar/workspace oculta páginas no visibles (`desk/layout.rs:70-77`); Reports visibles solo si el llamador puede leer la fila `Report` (solo `System Manager`) | Tests de visibilidad de workspaces (`ferris-api/src/workspace_store.rs:1380-1470`); **no hay** prueba de `Allow Modules` ni de permisos Page/Report | `referencia/doctypes-incluidos.md:84-85` afirma que los permisos por página salen del panel y sus endpoints; no existe tal endpoint | **No hay `Allow Modules`** (`grep -rn "allow_modules"` en Rust y docs: 0 resultados). `Module Profile` no lo lee nadie fuera del catálogo. No hay `Role Permission for Page and Report`: `Role Permission Manager` y `Permission Inspector` solo son **nombres reservados** (`ferris-schema/src/registry/reserved.rs:56-62`) y la herramienta de páginas/informes no existe ni como nombre. El "Report View" de una colección es agrupación cliente sobre `/api/resource` y no exige `report` |
| **C8** | Password hashing | **Implementado** | Argon2id, salt aleatorio, 64 MiB/3 iteraciones/4 lanes por defecto: `ferris-auth/src/password.rs:71-117`, `password/config.rs:28-42`. Se hashea al escribir un campo `Password` del motor (`ferris-document/src/engine/support/perm.rs:150-163` → `ferris-core/src/password.rs:74-89`); se enmascara en toda lectura HTTP (`support/perm.rs:211-225`, `PASSWORD_MASK` `ferris-core/src/password.rs:19`), con `read_secret` solo para contextos de servidor. Rehash al login si cambiaron parámetros (`password.rs:281-304`, `login/backend.rs:226-255`) | `POST /api/auth/password` (cambio, reautenticado) y alta/edición de `User` por `/api/resource/User` (`ferris-server/src/router/build.rs:496-499`) | `data.write-doc` sobre `User` hashea y enmascara con el mismo motor | Formulario de `User` (campo `Password` oculto y enmascarado); `Settings → Security` para cambio de contraseña | `ferris-auth/src/password.rs:310-377`; `login/tests.rs:300-345` (rehash); `ferris-document/src/engine/tests/fields.rs` (máscara) | `operaciones/seguridad.md:13, 29-31`; `configuracion/autenticacion.md:37-42` | No hay tabla `__Auth`: el hash vive en la columna `password` de `tabUser`. El efecto observable (nunca texto plano, nunca hash en la respuesta) sí es paritario. Algoritmo Argon2id, no PBKDF2-SHA256; es una mejora, no un gap |
| **C9** | Password policy / strength | **Parcial** | `validate_password` exige longitud en caracteres + clases configurable (`ferris-auth/src/password/config.rs:160-195`); `PasswordConfig` se mapea de `[auth]` (`:63-73`); defaults 8/upper/lower/number, símbolo opcional (`ferris-core/src/config/load.rs:144-156`). El hasher configurado se instala antes del backend (`ferris-server/src/server/run.rs:164-178`) | No hay endpoint de política; se configura en `config/ferris.toml` `[auth]` (`configuracion/autenticacion.md:11-43`) — **no** en `System Settings` como Frappe | El motor aplica la misma política en `data.write-doc` porque usa el hasher global | Sin UI de política en Ajustes (`grep password_min_length` en `ferris-desk-web/src` = 0); el cambio de contraseña y el reset la aplican | `password/config.rs:201-347`; `invitation/tests.rs:246`; `recovery/tests.rs` (reset aplica política) | `configuracion/autenticacion.md:26-30`; `operaciones/seguridad.md:29-31` | **No hay score mínimo** ni comprobación de diccionario/entropía: `grep -rni "zxcvbn\|password_score\|password_strength\|min_password_score"` en ambos repos y Docs = 0 resultados. La política es de composición, no de fuerza. Frappe ofrece `Minimum Password Score`; Ferris no |
| **C10** | Throttling de intentos de login | **Implementado** | Contador en memoria por IP y por cuenta, ventana configurable, sólo fallos (`ferris-auth/src/middleware/lockout.rs:20-113`); bloqueo persistido en `User.failed_login_attempts`/`locked_until` (`lockout.rs:115-192`, `user_store/mod.rs:379-420`); login consulta ambos antes de Argon2 (`ferris-api/src/session.rs:276-303`), registra fallo/éxito (`:320-330`), responde `429` (`lockout` + `session.rs:291-299`) | `POST /api/auth/login` (`ferris-server/src/router/build.rs:421`); defaults 5 intentos / 15 min (`ferris-core/src/config/load.rs:150-151`) | No aplica (la autenticación no pasa por WIT) | Formulario de login (`pages/LoginPage.tsx`); la política se ajusta en `[auth]` | `middleware/lockout.rs:198-321` (ventana, reset, persistencia); `login/tests.rs` (credenciales) | `configuracion/autenticacion.md:23-24, 88-91`; `operaciones/seguridad.md:23-27` | Por IP es **local al proceso**; la mitad de cuenta sí es persistida y compartida entre réplicas. No hay test HTTP del `429` (sí unitarios del limitador y del lockout persistido) |
| **C11** | Third-party auth: OAuth/Google/Facebook/LDAP | **Parcial** | OAuth2 authorization-code + PKCE + userinfo; OIDC rechazado en construcción (`ferris-auth/src/oauth/mod.rs:1-40`, `ferris-auth/src/oauth/client.rs`); rutas login/callback con `state` de un solo uso en cookie + `tab_oauth_state` (`ferris-api/src/oauth/routes.rs:160-260`); proveedores desde `[auth.oauth]` o desde `Social Login Key`/`Connected App` (`ferris-server/src/router/build.rs:131-181, 291-339, 810-820`); DocType `Social Login Key` (`ferris-integrations/src/doctypes/oauth.rs:46`) | `GET /api/oauth/providers`, `GET /api/oauth/{provider}/login`, `GET /api/oauth/{provider}/callback` (`oauth/routes.rs:166-172`) | No hay operación WIT de login externo | Botones/redirect en la página de login desde `GET /api/oauth/providers` (`pages/LoginPage.tsx:9-10, 240`; `lib/session.ts:177-207`); `Settings → Integraciones` para `Social Login Key` | `ferris-auth/src/oauth/tests.rs:52-419` (`sub` vinculado, estado de un solo uso, OIDC rechazado); `ferris-auth/src/oauth/state_store.rs` | `configuracion/autenticacion.md:248-297`; `guias/integraciones.md:141-150` | Google y Facebook **no son proveedores cableados**: cualquier OAuth2 se declara como configuración genérica; Google tiene además un conector de **contactos/calendar**, no de login (`ferris-integrations/src/runtime/google/mod.rs:1-20`). **LDAP no autentica**: hay `LDAP Settings` + mapeo y un trait `LdapConnector` (`runtime/ldap.rs:1-14, 119-130`), pero **no hay implementación del transporte ni integración con `UserStore`/login** (`grep -rn "impl LdapConnector" FerrisFramework` = 0 fuera de tests; `grep -rn ldap ferris-server/src` = 0). Los docs dicen que sirve «para autenticar usuarios» (`guias/integraciones.md:148-149`), lo que no es cierto hoy |
| **C12** | Sesiones por cookie | **Implementado** | `tower-sessions` + `axum-login` con cookie `HttpOnly`, `SameSite=Lax`, `Secure` y `__Host-` cuando hay TLS/HTTPS (`ferris-auth/src/login/wiring.rs:25-48`, `login/config.rs:18-22, 70-135`); expiración absoluta comprobada al leer (`wiring.rs:78-93`) + ventana deslizante (`config.rs:51-60`); CSRF por token de sesión en cabecera `X-CSRF-Token`, comparación en tiempo constante, API key y certificado exentos (`middleware/csrf.rs:84-172`); revocación por `logout`/`logout-all` y rotación de fingerprint al cambiar contraseña/MFA (`session.rs:565-620`, `login/user.rs:48-61`) | `POST /api/auth/login`, `GET /api/auth/session`, `POST /api/auth/logout`, `POST /api/auth/logout-all`, `GET /api/auth/sessions`, `DELETE /api/auth/sessions/{id}` (`ferris-server/src/router/build.rs:421-492`) | El host WASM hereda la sesión resuelta por la petición, no emite cookies | Login, `logout`, panel de sesiones y `X-CSRF-Token` en `lib/effects.ts`; sesión en `app/session.tsx` | `ferris-api/src/router/tests/session.rs:128-500`; `router/tests/csrf.rs`; `ferris-auth/src/login/tests.rs:387-415`; `middleware/lockout.rs` | `configuracion/autenticacion.md:55-135`; `operaciones/seguridad.md:10-27, 79-93` | Implementación completa y fail-closed: una sesión sin deadline absoluto no se considera viva; el CSRF se exige también en `logout`. No hay token bearer (decisión explícita) |

## C2 — Los 15 flags, uno a uno

Frappe enumera 15 derechos (`/tmp/opencode/frappe-basics/users-and-permissions.md:46-65`).
Ferris modela 13 (`permission.rs:13-28`; `permission.rs:42-59`; `policy.rs:125-133`).

| Flag | ¿Modelo? | ¿Aplicado en REST? | ¿Aplicado en WASM? | Dónde / por qué no |
|---|---|---|---|---|
| `read` | Sí | **Sí** | **Sí** | Lista filtra por `read_scope` y comprueba fila (`engine/read.rs:438-440, 620-640`); get exige `Read` (`read.rs:245`); WASM `docstore_list/get` usan el mismo motor (`host_impl/query.rs:148-185`) |
| `write` | Sí | **Sí** | **Sí** | `update` autoriza `Write` (`write/update.rs:28, 390`); WASM `write-doc`/`apply` (`host_impl/docstore.rs:1-120`) |
| `create` | Sí | **Sí** | **Sí** | `insert` autoriza `Create` (`write/insert.rs:170, 412`); el Single materializado es la única excepción documentada (`read.rs:295-340`) |
| `delete` | Sí | **Sí** | **Sí** | `delete` exige `Delete` (`write/delete.rs:156-162`, `delete_trash.rs:221`) |
| `submit` | Sí | **Sí** | **Sí** | `set_docstatus` mapea `Submitted → Permission::Submit` (`write/docstatus.rs:93-95`); WIT `set-docstatus` (`docstore.rs:411-441`); ruta REST `routes.rs:146` |
| `cancel` | Sí | **Sí** | **Sí** | `docstatus.rs:93-95`, ruta `:147` |
| `amend` | Sí | **Sí** | **Sí** | `amend` lee el origen con `Permission::Amend` (`write/amend.rs:39`); `api/store/lifecycle.rs:54-72`; ruta `:148` |
| `report` | Sí | **Parcial** | No (no hay operación) | Solo los `Report` guardados: `prepared_report` exige `Report` sobre el `ref_doctype` (`ferris-report/src/http.rs:255-277, 330`). La "Report View" de una colección (`lib/list-views.ts:29`) es agrupación cliente sobre `/api/resource` y **no** exige `report` |
| `export` | Sí | **No** | No | `GET /api/data/export/{doctype}` no recibe usuario ni comprueba `Permission::Export` ni `allow_export`: `ferris-api/src/data.rs:432-464`; `collect_export` solo filtra por `Read` vía `DocStore::list` (`data.rs:291-320`). `grep -rn "Permission::Export"` solo aparece en tests/política. El botón del Desk usa `allow_export` del DocType, no el flag (`pages/ListPage.tsx:142-166`) |
| `import` | Sí | **No** | No | `POST /api/data/import/{doctype}` llama `run_import`, que escribe con `DocStore::create/update` (`data.rs:106-145, 408-417`) y por tanto exige `create`/`write`, **no** `Import`. `doc_type_policy` retira `import` si `allow_import` es false (`policy.rs:269-272`), pero ningún llamador pregunta por ese derecho. La UI gatea por `allow_import` del DocType (`pages/ListPage.tsx:134-141`) |
| `set_user_permissions` | **No** | No | No | No existe variante en `Permission` (`permission.rs:13-28`), ni columna en `DocPerm` (`doctypes/docperm.rs:51-84`), ni en `DocPermRow` (`docperm.rs:62-81`), ni en la UI (`permissions-model.ts:15-29`). La gestión de `User Permission` existe, pero es una ruta de administrador (`router/user_permissions.rs:20-31`), no un derecho delegable |
| `share` | Sí | **Sí** | No (no hay op) | `guard_share`/`ensure_shareable` exigen `Permission::Share` (`ferris-api/src/store/meta.rs:79-99`, `collab.rs:58-70`) |
| `print` | Sí | **Sí** | No (no hay op) | `render_document` lee con `get_for(..., Permission::Print)` (`ferris-print/src/http/render.rs:126-141`) |
| `email` | Sí | **No** | No | Las rutas `/api/email/*` solo exigen `System Manager` (`ferris-server/src/router/email.rs:170-181, 357-364`); no se consulta el `Email` del DocType del documento. `grep -rn "Permission::Email"` fuera de la política/tests = 0 |

También existe `if_owner` (`permission.rs:265-299`, `policy.rs:274-290`) y
`apply_to_all_doctypes` (`policy.rs:292-299`); `if_owner` sí se aplica en el motor.

## Hallazgos críticos

1. **`import` y `export` son decorativos como derechos.** Un usuario con `read`
   puede exportar cualquier DocType por `GET /api/data/export/{doctype}` (limitado a
   las filas que puede leer), y uno con `create`/`write` puede importar o hacer
   *bulk update* sin que el flag `Import`/`Export` se consulte nunca. La política
   contiene los derechos, pero no hay punto de control. Evidencia:
   `FerrisCore/ferris-api/src/data.rs:106-145, 291-320, 408-464`;
   `grep -rn "Permission::\(Import\|Export\)" FerrisCore FerrisFramework` solo
   devuelve `policy.rs`, `permission.rs` y tests. Esto contradice
   `api/errores-y-permisos.md:62-64`.
2. **`email` no se aplica.** El derecho por DocType no se consulta en ninguna ruta;
   el envío está reservado a `System Manager` (`ferris-server/src/router/email.rs:170-181`).
   Un `DocPerm.email = true` no habilita nada y uno `false` no impide nada.
3. **Falta `set_user_permissions`.** No existe ni como variante del enum ni como
   columna de `DocPerm`; no se puede delegar la gestión de `User Permission`.
   Ferris solo la permite a `System Manager`/`Administrator`
   (`ferris-api/src/router/user_permissions.rs:20-31, 203-220, 309-320`).
4. **El Role Permission Manager no puede producir permisos de campo.**
   `RolePermissionsCard` solo edita nivel 0 (`components/settings/RolePermissions.tsx:9-12`);
   si se escribe una fila de nivel > 0 por API/CLI, `doc_type_policy` la descarta
   (`policy.rs:222-230`) y `has_permlevel_access` lee `meta.permissions`, no
   `tabDocPerm` (`ferris-schema/src/registry/stored.rs:223-225`). El único camino
   real es declarar el `RolePermission` en Rust o crear un `Custom DocPerm`.
   La CLI incluso avisa «los controles a nivel de campo no existen todavía»
   (`FerrisDocs/src/content/docs/cli/role-permissions.md:71-73`), contradiciendo
   `conceptos/permisos.md:126-150` y el código, que sí los implementa.
5. **`platform.can` no refleja el narrowing por Link.** `session_can` usa
   `check_permission`, que solo aplica `value_denied_by_user_permissions` cuando el
   DocType de la regla **es** el DocType consultado
   (`permission.rs:408-410`; `user_permission.rs:226-239`). Para un `Sales Order`
   restringido por `Customer`, `can("Sales Order","read","SO-1")` responde `true`
   aunque el `docstore.get` posterior devuelva `permission-denied`. Un plugin que
   confíe en `can` para pintar filas se equivoca.
6. **No hay `Allow Modules` y `Module Profile` está muerto.** `User` no tiene el
   campo (`ferris-auth/src/doctypes/user.rs`), `grep -rn "allow_modules"` = 0 y
   `Module Profile` solo aparece en el catálogo y en `reserved.rs`. Tampoco existe
   `Role Permission for Page and Report` (ni siquiera como nombre reservado);
   `Role Permission Manager` y `Permission Inspector` solo están en
   `reserved.rs:56-62` (`ferris-schema/src/registry/reserved.rs`).
7. **Roles automáticos incompletos.** `All` funciona
   (`policy.rs:296-306` + `engine.rs:303-306`), `Guest` existe solo como usuario
   anónimo y `Desk User` no se asigna nunca. El motor no conoce un bypass
   `Administrator` (solo `System Manager`, `permission.rs:399`), y el admin sembrado
   usa `System Manager` (`ferris-cli/src/commands/dev/seed.rs:13-17`). Además los
   docs dicen que `All` alcanza «a todos los visitantes, incluidos los anónimos»
   (`FerrisDocs/.../apps/distribution.md:148-155`), mientras el código lo define como
   «todo llamador autenticado» (`engine.rs:291-295`).
8. **Sin *score* de contraseña.** Hay política de composición (longitud + clases),
   pero no `Minimum Password Score`: `grep -rni "zxcvbn|password_score|min_password_score|password_strength"`
   en FerrisCore, FerrisFramework y FerrisDocs = 0. Un `Password1` de 9 caracteres
   pasa la política por defecto (`passwords_require_symbols=false`,
   `config/load.rs:149`).
9. **La restricción de página no es la de Frappe.** Hay visibilidad de `Workspace`
   por `roles`/`for_user` (`desk/layout.rs:54-77`), pero el DocType `Page` y el
   DocType `Report` son solo `System Manager` (`ferris-schema/src/doctypes/views.rs:47, 408`),
   así que no existe el modelo «este rol ve esta página/informe».
10. **Documentación con promesas falsas.** Además de (4) y (7):
    - `referencia/doctypes-incluidos.md:84-85` afirma que los permisos por página
      salen de «sus endpoints»; no hay endpoint de permisos de página.
    - `0.2/referencia/doctypes-incluidos.md:83` lista como DocTypes
      `Role Permission Manager` y `Role Permission for Page and Report`, que no
      existen como DocTypes; de ellos, solo `Role Permission Manager` aparece en
      `reserved.rs`.
    - `guias/integraciones.md:148-149` dice que `LDAP Settings` sirve «para
      autenticar usuarios»; no hay transporte ni integración con el login.

## No verificado

- **No se compiló ni se ejecutó ninguna prueba** (`cargo test`, `cargo check`, Desk
  SPA). Los veredictos se basan en lectura estática. En particular no se comprobó
  en caliente: el `403` de import/export, el comportamiento del Role Permission
  Manager con `permlevel > 0`, ni el `429` de login por HTTP (solo hay unitarios del
  limitador/persistencia).
- **Comportamiento del Desk en navegador**: no se ejercitó el formulario de `User`,
  el cambio de contraseña, el flujo OAuth real contra Google/Facebook ni el panel
  de sesiones. Las referencias de UI son a componentes y rutas, no a una ejecución.
- **OAuth contra proveedores reales**: los tests usan endpoints locales
  (`ferris-auth/src/oauth/tests.rs`); no se validó Google/Facebook en vivo.
- **LDAP**: no se verificó que exista un host que instale un `LdapConnector` fuera
  de este árbol; dentro de FerrisCore/FerrisFramework no hay ninguno, y el servidor
  no lo menciona (`grep -rn ldap ferris-server/src` = 0). Si un despliegue externo
  lo instala, la conclusión «LDAP no autentica» podría cambiar en ese host, no en
  este repositorio.
- **Multi-tenant/sitios**: no se revisó si la siembra de roles o la política de
  contraseñas difieren por sitio (`ferris tenant`, `site`). La ruta de servidor
  revisada es la de `ferris serve`.
- **Rendimiento/atomicidad** del snapshot de `User Permission` entre réplicas
  (ventana de 30 s) no se midió; solo se leyó el diseño
  (`operaciones/seguridad.md:73-77`).
