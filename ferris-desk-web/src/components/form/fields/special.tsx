/**
 * The remaining fieldtypes, one module per family.
 *
 * This file is the barrel `FormField` and the dashboard `ParamField` import
 * from, so a split inside `fields/` never touches a consumer:
 *
 * | Module | Controls |
 * |---|---|
 * | `color` | `ColorControl` |
 * | `geolocation` | `GeolocationControl` (vendored Leaflet + draw) |
 * | `signature` | `SignatureControl` (canvas → PNG data URL) |
 * | `barcode` | `BarcodeControl` (vendored JsBarcode) |
 * | `attach` | `AttachControl`, `AttachmentGalleryControl` (`/api/files`, `/api/engagement`) |
 * | `static` | `HtmlBlockControl`, `HeadingControl`, `ButtonControl` |
 * | `widget` | `WidgetControl` (extension slot) |
 */

export { ColorControl } from "./color";
export { GeolocationControl } from "./geolocation";
export { SignatureControl } from "./signature";
export { BarcodeControl } from "./barcode";
export { AttachControl, AttachmentGalleryControl, ImageControl } from "./attach";
export { HtmlBlockControl, HeadingControl, ButtonControl } from "./static";
export { WidgetControl } from "./widget";
