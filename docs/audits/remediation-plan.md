# Plan de cierre de paridad — Frappe «basics»

> **Estado:** cerrado. Ver [`parity-closure.md`](parity-closure.md).

**Objetivo:** llevar las 71 filas de la auditoría a `Implementado`, salvo las 2
que son `N/A` por diseño (multi-tenant por puerto y Form Tour fuera de basics),
sin convertir Ferris en una copia 1:1.

**Regla de producto:** el core expone la función y el método público; el Desk
la consume; una app WASM puede sustituir la UI o el método. Print, Email y
Portal se quedan como servicios mínimos: no se añaden builders nativos.

**Punto de partida:** Framework `285870b` (+ un cambio local ajeno en
`ferris-server/src/router/build.rs`), Core `1010620`.

## Criterio de cierre por fila

Una fila se cierra cuando:

1. El motor aplica la regla (no solo la declara).
2. Existe API pública nativa (REST o `Module`).
3. Existe API pública WASM cuando la fila es de datos/plataforma.
4. El Desk/CLI la usa.
5. Hay prueba del camino, no solo de la unidad.
6. FerrisDocs la describe sin overclaim.

## Olas

### Ola 1 — Núcleo de datos y reglas (Core)

| Fila | Trabajo | Aceptación |
|---|---|---|
| A13 | Unificar `Custom Field`/`Property Setter` con la tabla que lee `effective_meta` | Crear por el DocType y por `/api/customization` produce el mismo efecto; borrar revierte |
| A4 | Evaluar `depends_on`/`mandatory_depends_on`/`read_only_depends_on` en el servidor | `POST` directo sin campo obligatorio → 400; read-only no se puede escribir |
| A15 | `no_copy`, `non_negative`, `set_only_once`, `collapsible*` | Duplicar respeta `no_copy`; negativo → 400; set-only-once → 400; sección colapsable renderizada |
| A11 | `show_title_field_in_link` | El toggle cambia el label del Link en Desk y API de metadata |
| A12 | `is_submittable` | Submit de un DocType no submittable → 400 |
| B2 | Hooks que faltan y orden | `AfterDelete`, submit con validate/on_update/on_change, `BeforeInsert` antes de validar, `OnTrash` en batch |
| B7 | `write-disposition.silent` y borrado batch | Create/update silenciosos no reentran; batch delete emite `OnTrash` |

### Ola 2 — Permisos y usuarios (Core + Desk)

| Fila | Trabajo | Aceptación |
|---|---|---|
| C2 | Aplicar `Import`/`Export`/`Email`; añadir `set_user_permissions` | Un rol sin el flag recibe 403; el flag habilita |
| C3 | `permlevel` único entre `DocPerm`, `Custom DocPerm` y `meta.permissions` | Nivel > 0 editable y aplicado en lectura/escritura |
| C5 | `platform.can` con User Permissions por Link | `can` coincide con `get`/`list` |
| C6 | Guest/All/Administrator/Desk User | Roles automáticos asignados y aplicados |
| C7 | Allow Modules y permisos Page/Report | Módulos ocultos; página/informe no autorizado → 403 |
| C9 | Password score | Config `password_score` y rechazo de contraseñas débiles |
| C11 | LDAP login real | Bind LDAP y creación/mapeo de usuario |

### Ola 3 — APIs públicas (Framework/Core)

| Fila | Trabajo | Aceptación |
|---|---|---|
| A9/A10 | Provider virtual por WIT | Una app declara un Virtual DocType y el host lista/lee/escribe por el guest |
| F4 | `Module` uniforme | Email/integrations/realtime/jobs/scheduler/website/script montan por el contrato o se declara la excepción |
| F2/F3 | WIT print/email/collab/search/workspaces/import-export/tours | Funciones públicas + host + tests `wit_parses` |
| E3 | Email mínimo con referencia a documento y adjuntos | `SendRequest` acepta `reference_doctype/name` y adjuntos; Communication enlaza al documento |
| E4 | Print mínimo | Formatos, preview y render siguen; no builder |

### Ola 4 — Desk

| Fila | Trabajo | Aceptación |
|---|---|---|
| D1 | Paginación real, tamaño, búsqueda de lista | Página anterior/siguiente, selector y búsqueda server-side |
| D2/D8 | Email en formulario y timeline | Enviar desde el formulario y ver el correo en el timeline |
| D4 | Tree editable | Reparentar/mover/borrar con API y UI |
| D5 | Report group-by y edición | Guardar/editar definición con agrupación; endpoint lo ejecuta |
| D6 | Gantt editable | Mover fechas con drag y persistir |
| D9 | Búsqueda global completa | Documentos, páginas, informes, comandos y DocTypes |
| D13 | Bulk delete server-side y gate por delete | Una petición batch; sin create pero con delete funciona |
| D14 | Export completo/JSON desde UI | Export filtrado y JSON |
| D15 | Form Tour `next_condition` | Condición evaluada sin `eval` |

### Ola 5 — Plataforma y operación

| Fila | Trabajo | Aceptación |
|---|---|---|
| E5/E6 | `X-Frappe-Site-Name`, sitio por defecto, common config, precedencia, claves extra | Config común leída; entorno > sitio > default; claves arbitrarias |
| E8 | `logs/`, `env/` o equivalentes documentados, `Procfile`/proceso | `ferris init` crea el layout y `doctor` lo valida |
| E9 | `/private/files`, `/backups` | Descarga autorizada |
| E10 | Bundling mínimo de assets de app | Hash/cache y helper de inclusión; o declarar equivalente |
| E11/E13 | bench init y deploy | `ferris init` y `deploy` cubren el flujo documentado |
| E15 | SMS mínimo | Canal `sms` en `io.notify` o proveedor mínimo |
| E18 | Cerrar la capa operativa | `doctor` y docs sin gaps |

### Ola 6 — Documentación

- Corregir las 6 afirmaciones falsas y 16 inexactas de FerrisDocs.
- Actualizar la matriz de paridad a `Implementado`/`N/A` reales.
- Añadir las páginas de los métodos nuevos (WIT, permisos, config, assets).

## Estado

| Ola | Estado |
|---|---|
| 1 | **cerrada** |
| 2 | **cerrada** |
| 3 | **cerrada** |
| 4 | **cerrada** |
| 5 | **cerrada** |
| 6 | **cerrada** |
