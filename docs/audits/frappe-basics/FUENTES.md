# Fuentes de la auditoría

Descargadas el 2026-11-30 desde `https://docs.frappe.io` con
`Accept: text/markdown`. Las copias locales usadas durante la auditoría están en
`/tmp/opencode/frappe-basics/` (fuera del repositorio).

| # | Página | Uso |
|---:|---|---|
| 1 | `/framework/user/en/basics` | Índice: DocTypes, Desk, permisos, realtime, jobs, email, printing |
| 2 | `/basics/why` | RAD, batteries, deployment, multi-tenant, extensibilidad |
| 3 | `/basics/architecture` | bench, virtualenv, procesos |
| 4 | `/basics/apps` | estructura de app, hooks.py, modules.txt, patches.txt, public/templates/www |
| 5 | `/basics/sites` | sites, apps.txt, common config, resolución por Host |
| 6 | `/basics/site_config` | claves y precedencia de configuración |
| 7 | `/basics/directory-structure` | apps/sites/logs/config/env/Procfile |
| 8 | `/basics/static-assets` | assets, public/private files, backups |
| 9 | `/basics/asset-bundling` | build/watch, formatos, hash, npm, helpers |
| 10 | `/basics/doctypes` | DocType, metadatos, tabla, list/form |
| 11 | `/basics/doctypes/modules` | módulos |
| 12 | `/basics/doctypes/docfield` | DocField y propiedades |
| 13 | `/basics/doctypes/fieldtypes` | 38 fieldtypes |
| 14 | `/basics/doctypes/naming` | 9 métodos de naming y Document Naming Rule |
| 15 | `/basics/doctypes/controllers` | controladores, 21 hooks, ORM, documento |
| 16 | `/basics/doctypes/child-doctype` | child table y parent/parenttype/parentfield/idx |
| 17 | `/basics/doctypes/single-doctype` | Single y `tabSingles` |
| 18 | `/basics/doctypes/virtual-doctype` | Virtual DocType y provider |
| 19 | `/basics/virtual_docfield` | Virtual DocField y virtual child table |
| 20 | `/basics/doctypes/form_&_view_settings` | title_field y show_title_field_in_link |
| 21 | `/basics/doctypes/frameworktatus` | DocStatus (la página devolvió un 500 el 2026-11-30; se usó el índice y el código) |
| 22 | `/basics/doctypes/customize` | Custom Field, Property Setter, Customize Form, scripts, Custom DocPerm |
| 23 | `/basics/doctypes/actions-and-links` | DocType Action, DocType Link, Connections |
| 24 | `/basics/users-and-permissions` | User, Role, DocPerm, permlevel, User Permissions, password, login, OAuth |

> La página `frameworktatus` no se pudo obtener (500 del sitio). El checklist A12
> se verificó contra el índice de «basics», la documentación de DocStatus de
> FerrisDocs y el motor (`ferris-document/src/engine/write/docstatus.rs`).
