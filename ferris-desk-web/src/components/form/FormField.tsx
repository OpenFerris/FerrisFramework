
/**
 * One field of a `FormView`, with the shared label/required/error chrome.
 *
 * The core decides the type, the label, the flags and the error; this component
 * maps `fieldtype` to the widget that fits and never validates. Every branch
 * that the Leptos `field_renderer.rs` names exists here too; the only fallback
 * is `Data`'s plain input, for a fieldtype this build does not know yet.
 *
 * `Table` and the action-bearing types (`Button`, `Attachment Gallery`) get the
 * whole row or their own caption, exactly like the Rust renderer; a `Heading`
 * and an `HTML` block skip the label/error chrome because they are content, not
 * inputs.
 */

import { Match, Show, Switch } from "solid-js";

import {
  Field,
  FieldContent,
  FieldDescription,
  FieldError,
  FieldLabel,
} from "@/components/ui/field";

import { isNumericType } from "@/lib/form-layout";
import { translate } from "@/lib/translate";
import type { FieldState, FormCommand } from "@/types/bridge";

import { ChildTable } from "./ChildTable";
import { CheckControl, RatingControl, SelectControl } from "./fields/choice";
import {
  DateControl,
  DatetimeControl,
  TimeControl,
  WeekControl,
} from "./fields/date";
import {
  LinkControl,
  ModuleListControl,
  MultiLinkControl,
  ReportRolesControl,
  RolesControl,
  TagsControl,
} from "./fields/link";
import {
  CurrencyControl,
  DurationControl,
  NumberControl,
  PercentControl,
} from "./fields/number";
import { MarkdownControl, RichTextControl } from "./fields/rich";
import {
  AttachControl,
  AttachmentGalleryControl,
  BarcodeControl,
  ButtonControl,
  ColorControl,
  GeolocationControl,
  HeadingControl,
  HtmlBlockControl,
  ImageControl,
  SignatureControl,
  WidgetControl,
} from "./fields/special";
import {
  CodeControl,
  DataControl,
  EmailControl,
  JsonControl,
  PasswordControl,
  PhoneControl,
  ReadOnlyControl,
  TextAreaControl,
  UrlControl,
} from "./fields/text";
import {
  NO_CAPTION,
  NO_FOR_LABEL,
  type ControlProps,
  type FormContext,
} from "./fields/types";

export interface FormFieldProps {
  field: FieldState;
  /** The table/rich widget takes the entire section row. */
  wide: boolean;
  readOnly: boolean;
  required: boolean;
  /** The document the action-bearing widgets act on. */
  ctx: FormContext;
  childMeta: unknown;
  onNeedMeta: (fieldname: string, doctype: string) => void;
  onCommand: (command: FormCommand) => void;
  onText: (text: string) => void;
  onCheck: (checked: boolean) => void;
  onBlur: () => void;
}

export function FormField(props: FormFieldProps) {
  const type = () => props.field.fieldtype;
  const id = () =>
    `field-${props.field.fieldname.replace(/[^a-zA-Z0-9_-]/g, "-")}`;
  const errorId = () => `${id()}-error`;
  const hintId = () => `${id()}-hint`;
  const label = () => props.field.label || props.field.fieldname;

  const placeholder = () => {
    if (props.field.placeholder !== null) {
      return props.field.placeholder;
    }
    return props.field.placeholder_key === null
      ? ""
      : translate(props.field.placeholder_key);
  };

  const description = () => {
    if (props.field.description !== null) {
      return props.field.description;
    }
    return props.field.description_key === null
      ? ""
      : translate(props.field.description_key);
  };

  const describedBy = () => {
    const ids: string[] = [];
    if (description() !== "") {
      ids.push(hintId());
    }
    if (props.field.error !== null) {
      ids.push(errorId());
    }
    return ids.length === 0 ? undefined : ids.join(" ");
  };

  // Getters, not a snapshot: Solid's prop helpers define live getters over the
  // spread source, so a view update reaches the widget without remounting it.
  // A plain object here froze `field` at the first render, which left errors
  // and `fetch_from` values invisible until the next navigation.
  const control = () => ({
    get field() {
      return props.field;
    },
    get id() {
      return id();
    },
    get readOnly() {
      return props.readOnly;
    },
    get required() {
      return props.required;
    },
    get describedBy() {
      return describedBy();
    },
    get ctx() {
      return props.ctx;
    },
    get onText() {
      return props.onText;
    },
    get onCheck() {
      return props.onCheck;
    },
    get onBlur() {
      return props.onBlur;
    },
  });

  const labelable = () => !NO_FOR_LABEL.has(type());
  const caption = () => !NO_CAPTION.has(type());

  const requiredMark = () => (
    <Show when={props.required}>
      <span class="text-destructive" aria-hidden="true">
        {" *"}
      </span>
    </Show>
  );

  return (
    <Show
      when={
        type() !== "Heading" &&
        type() !== "HTML" &&
        type() !== "Button" &&
        type() !== "Widget"
      }
      fallback={
        <div class={`min-w-0${props.wide ? " [grid-column:1/-1]" : ""}`}>
          <Switch>
            <Match when={type() === "Heading"}>
              <HeadingControl {...control()} />
            </Match>
            <Match when={type() === "HTML"}>
              <HtmlBlockControl {...control()} />
            </Match>
            <Match when={type() === "Button"}>
              <ButtonControl {...control()} />
            </Match>
            <Match when={type() === "Widget"}>
              <WidgetControl {...control()} />
            </Match>
          </Switch>
          <Show when={props.field.error}>
            {(error) => (
              <p
                class="text-xs break-words text-destructive"
                id={errorId()}
                role="alert"
              >
                {translate(error())}
              </p>
            )}
          </Show>
        </div>
      }
    >
      <Show
        when={type() !== "Table"}
        fallback={
          <div
            class="flex min-w-0 flex-col gap-1.5 [grid-column:1/-1]"
            role="group"
          >
            <ChildTable
              field={props.field}
              readOnly={props.readOnly}
              required={props.required}
              childMeta={props.childMeta}
              onNeedMeta={props.onNeedMeta}
              onCommand={props.onCommand}
            />
          </div>
        }
      >
        <Field
          data-name="FormField"
          class={`min-w-0${props.wide ? " [grid-column:1/-1]" : ""}`}
          data-invalid={props.field.error !== null}
          aria-describedby={describedBy()}
        >
          <Show
            when={type() === "Check"}
            fallback={
              <>
                <Show when={caption()}>
                  <FieldLabel
                    class={props.field.bold ? "font-semibold" : undefined}
                    for={labelable() ? id() : undefined}
                  >
                    <span class="min-w-0 break-words">{label()}</span>
                    {requiredMark()}
                  </FieldLabel>
                </Show>
                <FieldContent>
                  <FieldControl {...control()} type={type()} />
                </FieldContent>
              </>
            }
          >
            {/* Frappe draws a Check as one row: the box and its caption
                together, not a caption with an empty line underneath. */}
            <div class="flex min-h-9 items-center gap-2">
              <FieldControl {...control()} type={type()} />
              <FieldLabel class="cursor-pointer" for={id()}>
                <span class="min-w-0 break-words">{label()}</span>
                {requiredMark()}
              </FieldLabel>
            </div>
          </Show>
          <Show when={props.field.error}>
            {(error) => (
              <FieldError id={errorId()}>{translate(error())}</FieldError>
            )}
          </Show>
          <Show when={description() !== ""}>
            <FieldDescription id={hintId()}>{description()}</FieldDescription>
          </Show>
        </Field>
      </Show>
    </Show>
  );
}

interface ControlSwitchProps extends ControlProps {
  type: string;
}

function FieldControl(props: ControlSwitchProps) {
  return (
    <Switch fallback={<DataControl {...props} />}>
      <Match when={props.type === "Select"}>
        <SelectControl {...props} />
      </Match>
      <Match when={props.type === "Check"}>
        <CheckControl {...props} />
      </Match>
      <Match when={props.type === "Rating"}>
        <RatingControl {...props} />
      </Match>
      <Match when={props.field.fieldname === "roles" && props.ctx.doctype === "User"}>
        <RolesControl {...props} />
      </Match>
      <Match
        when={
          props.field.fieldname === "allow_modules" && props.ctx.doctype === "User"
        }
      >
        <ModuleListControl {...props} />
      </Match>
      <Match
        when={
          props.field.fieldname === "allowed_roles" && props.ctx.doctype === "Report"
        }
      >
        <ReportRolesControl {...props} />
      </Match>
      <Match when={props.field.fieldname === "tags"}>
        <TagsControl {...props} />
      </Match>
      <Match when={props.type === "Table MultiSelect"}>
        <MultiLinkControl {...props} />
      </Match>
      <Match when={props.type === "Link" || props.type === "Dynamic Link"}>
        <LinkControl {...props} />
      </Match>
      <Match
        when={
          props.type === "Text" ||
          props.type === "Small Text" ||
          props.type === "Long Text"
        }
      >
        <TextAreaControl {...props} />
      </Match>
      <Match when={props.type === "Text Editor"}>
        <RichTextControl {...props} />
      </Match>
      <Match when={props.type === "Markdown Editor"}>
        <MarkdownControl {...props} />
      </Match>
      <Match when={props.type === "Code" || props.type === "HTML Editor"}>
        <CodeControl {...props} />
      </Match>
      <Match when={props.type === "JSON"}>
        <JsonControl {...props} />
      </Match>
      <Match when={props.type === "Password" || props.type === "Secret"}>
        <PasswordControl {...props} />
      </Match>
      <Match when={props.type === "Currency"}>
        <CurrencyControl {...props} />
      </Match>
      <Match when={props.type === "Percent"}>
        <PercentControl {...props} />
      </Match>
      <Match when={props.type === "Duration"}>
        <DurationControl {...props} />
      </Match>
      <Match when={isNumericType(props.type)}>
        <NumberControl {...props} />
      </Match>
      <Match when={props.type === "Date"}>
        <DateControl {...props} />
      </Match>
      <Match when={props.type === "Datetime"}>
        <DatetimeControl {...props} />
      </Match>
      <Match when={props.type === "Time"}>
        <TimeControl {...props} />
      </Match>
      <Match when={props.type === "Week"}>
        <WeekControl {...props} />
      </Match>
      <Match when={props.type === "Email"}>
        <EmailControl {...props} />
      </Match>
      <Match when={props.type === "Phone"}>
        <PhoneControl {...props} />
      </Match>
      <Match when={props.type === "URL"}>
        <UrlControl {...props} />
      </Match>
      <Match when={props.type === "Color"}>
        <ColorControl {...props} />
      </Match>
      <Match when={props.type === "Geolocation"}>
        <GeolocationControl {...props} />
      </Match>
      <Match when={props.type === "Barcode"}>
        <BarcodeControl {...props} />
      </Match>
      <Match when={props.type === "Attach" || props.type === "File"}>
        <AttachControl {...props} />
      </Match>
      <Match when={props.type === "Image"}>
        <ImageControl {...props} />
      </Match>
      <Match when={props.type === "Attach Image"}>
        <AttachControl {...props} />
      </Match>
      <Match when={props.type === "Attachment Gallery"}>
        <AttachmentGalleryControl {...props} />
      </Match>
      <Match when={props.type === "Signature"}>
        <SignatureControl {...props} />
      </Match>
      <Match when={props.type === "Read Only"}>
        <ReadOnlyControl {...props} />
      </Match>
    </Switch>
  );
}
