# ADR 0008 — Tours guiados y datos masivos

- Estado: aceptado
- Fecha: 2026-11-28
- Relacionado: ADR 0003, ADR 0007, ADR 0014

> **Nota (ADR 0014).** El builder visual de Print, el Letterhead y la UI
> propia de correo se retiraron después de esta ADR. Print queda en engine,
> formatos y visor simple; Email en la API `/api/email/*` sobre los DocTypes;
> Web Forms es HTML/JS/CSS crudo. Las referencias de esta ADR a esas
> superficies son históricas.

## Contexto

La documentación de Frappe sitúa tres operaciones en el corazón del Desk que
este repositorio todavía no ofrecía en la SPA:

- **Form Tours**: tours almacenados como `Form Tour` + `Form Tour Step` y
  leídos por `GET /api/doctype/form-tours/{doctype}`.
- **Data Import**: filas JSON contra `POST /api/data/import/{doctype}`.
- **Bulk Update**: un campo aplicado a una selección contra
  `POST /api/data/bulk-update/{doctype}`.

El backend ya existía; faltaba la superficie de producto. Escribir un segundo
runner en TypeScript habría duplicado validación, hooks, naming, permisos y el
recorrido de errores por fila.

## Decisión

La SPA es una capa de presentación sobre esos endpoints:

- `lib/form-tours.ts` parsea la respuesta y `components/form/FormTour.tsx`
  pinta el foco, la tarjeta, el teclado y el cierre. El tour se elige en el menú
  del formulario; no se auto-inicia ni se hardcodea.
- `DataImportDialog` acepta CSV/JSON, propone un mapping por fieldname o
  etiqueta, deja asignar cada columna a un campo del DocType (o ignorarla),
  previsualiza el resultado y llama al endpoint. `lib/csv.ts` implementa RFC
  4180 (comillas, comas y CRLF) y convierte Check/Int/Float/JSON según el
  metadato.
- `BulkUpdateDialog` aplica un único campo a los nombres seleccionados; el
  servidor comprueba el permiso de escritura de cada documento.
- Las acciones se gatean con `allow_import` y con una selección no vacía. La UI
  nunca itera escrituras por su cuenta.
- `Form Tour` se enlaza desde el workspace Build para que sea descubrible.

`next_condition` se acepta en el contrato pero no se evalúa en cliente: es
JavaScript arbitrario y la CSP prohíbe `unsafe-eval`. Un tour con condiciones
avanza igualmente; una evaluación segura requerirá un intérprete de expresiones
del core. `show_first_document_tour` tampoco cambia la selección del documento:
el tour se abre sobre el formulario actual.

## Consecuencias

- Los tours, la importación y la edición masiva comparten la política del
  servidor; no hay una segunda ruta de escritura.
- Los informes por fila se muestran sin abortar el lote.
- El mapeo visual de columnas cubre el asistente de importación de Frappe; el
  servidor sigue siendo el único que valida y escribe.
- Siguen fuera de esta entrega, por tamaño y por no tener aún el runner de
  producto: el editor compartido de Workspaces/Sidebar, el Print Format Builder
  visual, la consola de scripts y el correo dentro del Desk.

## Actualización — ola de paridad (2026-11-28)

La misma regla se aplicó a las superficies que faltaban:

- **Print Center** (`components/form/PrintDialog.tsx`): elige el `Print Format`
  guardado o el builtin, salida PDF/HTML, papel y orientación, y previsualiza
  con `POST /api/print/preview/{doctype}`; imprimir/descargar usa
  `POST /api/print/{doctype}/{name}`. El cliente no renderiza plantillas. El
  formulario de `Print Format` añade un builder que edita la plantilla y la
  previsualiza inline antes de guardar por el endpoint de recursos.
- **Sidebar por usuario** (`lib/sidebar-prefs.ts`): orden, ocultación y reset
  guardados en `ferris.sidebar.preferences`; la definición del workspace no se
  modifica y la capa compartida «para todos» sigue pendiente.
- **User Permissions** (`/api/authz/user-permissions` en Core +
  `UserPermissionsCard`): lista, alta y borrado por administrador; cada write
  refresca el snapshot que el motor ya aplica.
- **List Report guardable** (`Report.query`): columnas, filtros, orden y límite
  ejecutados por el endpoint de lista; Query/Script/Custom se declaran no
  ejecutables en este Desk en lugar de simularse.
- **Import mapping**: columnas asignadas a campos antes de importar.
- **Historial de versiones**: el formulario muestra el diff por campo y ofrece
  restaurar un snapshot; la restauración vuelve a entrar por `DocStore::update`
  y crea una versión nueva, nunca reescribe el historial.

El gap restante y su prioridad se mantienen en `docs/frappe-parity.md`.
