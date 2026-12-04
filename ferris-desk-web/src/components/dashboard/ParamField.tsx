
/**
 * One widget parameter, edited with the same controls as a document field.
 *
 * The reference panel is not a second form engine: it maps each
 * `WidgetParam` to a `FormField` and hands it to
 * `render_form_field` (`ferris-web/src/views/dashboard/params/{mod,panel}.rs`).
 * This component does the same with the Solid field controls, so a `Text
 * Editor` parameter is Quill, a `Geolocation` is the Leaflet map, a `Link`
 * opens the document picker and an `Attach` uploads through `/api/files`.
 *
 * The mapping rules are the reference's (`params/fieldtype.rs`):
 * - a canonical drawable fieldtype wins as declared;
 * - a non-empty `options` means `Select`;
 * - the legacy kinds map to their equivalent (`bool`→`Check`,
 *   `number`→`Float`, `doctype`→`Link`, `json`→`JSON`);
 * - anything else is `Data`, a control that always renders.
 *
 * Widget parameters carry a plain string, so no document context exists:
 * `FormContext` is a no-op stub and every control writes through `onText`.
 */

import { Field, FieldContent, FieldDescription, FieldError, FieldLabel } from "@/components/ui/field";
import {
  CheckControl,
  RatingControl,
  SelectControl,
} from "@/components/form/fields/choice";
import {
  DateControl,
  DatetimeControl,
  TimeControl,
  WeekControl,
} from "@/components/form/fields/date";
import { LinkControl, MultiLinkControl } from "@/components/form/fields/link";
import {
  CurrencyControl,
  NumberControl,
  PercentControl,
} from "@/components/form/fields/number";
import { MarkdownControl, RichTextControl } from "@/components/form/fields/rich";
import {
  AttachControl,
  BarcodeControl,
  ColorControl,
  GeolocationControl,
  SignatureControl,
} from "@/components/form/fields/special";
import {
  CodeControl,
  DataControl,
  EmailControl,
  JsonControl,
  PasswordControl,
  ReadOnlyControl,
  TextAreaControl,
  UrlControl,
} from "@/components/form/fields/text";
import type {
  ControlProps,
  FormContext,
} from "@/components/form/fields/types";
import type { JsonValue } from "@/types/bridge";

import type { WidgetParam } from "@/lib/dashboard";
import { paramFieldState } from "./param-state";

/** No document exists in a settings drawer; every document-only hook is inert. */
const CONTEXT: FormContext = {
  doctype: "",
  name: "",
  isNew: true,
  doc: null as JsonValue,
  fieldText: () => "",
  reload: () => {},
  notify: () => {},
  runAction: () => {},
  canRunAction: () => false,
};

export interface ParamFieldProps {
  param: WidgetParam;
  value: string;
  error: string | undefined;
  onChange: (value: string) => void;
}

export function ParamField(props: ParamFieldProps) {
  const label = () => (props.param.label ?? "").trim() || props.param.name;
  const id = () => `dashboard-param-${props.param.name}`;
  const controlProps = (): ControlProps => ({
    field: paramFieldState(props.param, props.value),
    id: id(),
    readOnly: props.param.read_only,
    required: props.param.required,
    ctx: CONTEXT,
    onText: (text) => props.onChange(text),
    onCheck: (checked) => props.onChange(checked ? "1" : "0"),
    onBlur: () => {},
  });

  return (
    <Field>
      <FieldLabel for={id()}>
        {label()}
        {props.param.required ? (
          <span class="text-destructive" aria-hidden="true">
            *
          </span>
        ) : null}
      </FieldLabel>
      <FieldContent>
        <Control props={controlProps()} />
      </FieldContent>
      {props.param.description !== undefined ? (
        <FieldDescription>{props.param.description}</FieldDescription>
      ) : null}
      {props.error !== undefined ? <FieldError>{props.error}</FieldError> : null}
    </Field>
  );
}

/** Pick the field control for the parameter's canonical fieldtype. */
function Control(props: { props: ControlProps }) {
  const fieldtype = () => props.props.field.fieldtype;
  switch (fieldtype()) {
    case "Check":
      return <CheckControl {...props.props} />;
    case "Select":
      return <SelectControl {...props.props} />;
    case "Text Editor":
      return <RichTextControl {...props.props} />;
    case "Markdown Editor":
      return <MarkdownControl {...props.props} />;
    case "Geolocation":
      return <GeolocationControl {...props.props} />;
    case "Signature":
      return <SignatureControl {...props.props} />;
    case "Barcode":
      return <BarcodeControl {...props.props} />;
    case "Attach":
    case "File":
    case "Image":
    case "Attach Image":
      return <AttachControl {...props.props} />;
    case "Link":
    case "Dynamic Link":
      return <LinkControl {...props.props} />;
    case "Table MultiSelect":
      return <MultiLinkControl {...props.props} />;
    case "Int":
    case "Float":
    case "Duration":
      return <NumberControl {...props.props} />;
    case "Currency":
      return <CurrencyControl {...props.props} />;
    case "Percent":
      return <PercentControl {...props.props} />;
    case "Rating":
      return <RatingControl {...props.props} />;
    case "Date":
      return <DateControl {...props.props} />;
    case "Datetime":
      return <DatetimeControl {...props.props} />;
    case "Time":
      return <TimeControl {...props.props} />;
    case "Week":
      return <WeekControl {...props.props} />;
    case "Color":
      return <ColorControl {...props.props} />;
    case "Code":
      return <CodeControl {...props.props} />;
    case "JSON":
      return <JsonControl {...props.props} />;
    case "Email":
      return <EmailControl {...props.props} />;
    case "URL":
      return <UrlControl {...props.props} />;
    case "Password":
    case "Secret":
      return <PasswordControl {...props.props} />;
    case "Read Only":
      return <ReadOnlyControl {...props.props} />;
    case "Text":
    case "Small Text":
    case "Long Text":
      return <TextAreaControl {...props.props} />;
    default:
      return <DataControl {...props.props} />;
  }
}
