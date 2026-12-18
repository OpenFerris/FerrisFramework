/**
 * Settings: the `DocType` field vocabulary.
 *
 * The canonical list comes from the server (`GET /api/doctype/fieldtypes`, i.e.
 * `ferris-schema`'s `FIELDTYPES`); this module only types it, says which kinds
 * cannot be saved without `options`, and names the layout properties the
 * builder edits as first-class keys. Pure data and predicates: no Solid, no
 * DOM, no network.
 *
 * Re-exported by `./settings`, which stays the public facade.
 */

/**
 * One entry of `GET /api/doctype/fieldtypes`.
 *
 * The list is the server's canonical vocabulary (`ferris-schema`'s
 * `FIELDTYPES`); the builder never carries its own copy. `layout` marks the
 * structural breaks and `virtual` marks types that have no value column of
 * their own (a `Table` lives in a child table).
 */
export interface FieldTypeOption {
  name: string;
  layout: boolean;
  virtual: boolean;
}

/** The field kinds that cannot be saved without an `options` value. */
export function needsOptions(fieldtype: string): boolean {
  return (
    fieldtype === "Select" ||
    fieldtype === "Link" ||
    fieldtype === "Table" ||
    fieldtype === "Image"
  );
}

/** The field-role/placement keys the builder edits as first-class properties. */
export const DOCTYPE_LAYOUT_FIELDS = [
  ["title_field", "views.doctype_builder.layout_title_field", "Title field"],
  ["image_field", "views.doctype_builder.layout_image_field", "Image field"],
  ["icon_field", "views.doctype_builder.layout_icon_field", "Icon field"],
  ["color_field", "views.doctype_builder.layout_color_field", "Color field"],
  ["subject_field", "views.doctype_builder.layout_subject_field", "Subject field"],
  ["content_field", "views.doctype_builder.layout_content_field", "Content field"],
  ["sender_field", "views.doctype_builder.layout_sender_field", "Sender field"],
  ["recipient_field", "views.doctype_builder.layout_recipient_field", "Recipient field"],
] as const;

/** The boolean placement keys the builder edits as first-class properties. */
export const DOCTYPE_LAYOUT_FLAGS = [
  ["quick_entry", "views.doctype_builder.layout_quick_entry", "Quick entry"],
  ["in_sidebar", "views.doctype_builder.layout_in_sidebar", "Sidebar"],
  ["in_create", "views.doctype_builder.layout_in_create", "Create"],
  ["in_dialog", "views.doctype_builder.layout_in_dialog", "Dialog"],
  ["in_preview", "views.doctype_builder.layout_in_preview", "Preview"],
  ["in_dashboard", "views.doctype_builder.layout_in_dashboard", "Dashboard"],
] as const;
