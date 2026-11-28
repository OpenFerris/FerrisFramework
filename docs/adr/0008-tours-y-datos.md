# ADR 0008 — Tours guiados y datos masivos

- Estado: aceptado
- Fecha: 2026-11-28
- Relacionado: ADR 0003, ADR 0007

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
- `DataImportDialog` acepta CSV/JSON, exige cabeceras que sean fieldnames,
  previsualiza y llama al endpoint. `lib/csv.ts` implementa RFC 4180 (comillas,
  comas y CRLF) y convierte Check/Int/Float/JSON según el metadato.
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
- La importación exige que la cabecera CSV sea el fieldname; un mapeo visual de
  columnas (el asistente de Frappe) queda como siguiente paso.
- Siguen fuera de esta entrega, por tamaño y por no tener aún el runner de
  producto: el editor de Workspaces/Sidebar, el Report Builder, el Print Format
  Builder, la consola de scripts y el correo dentro del Desk.
