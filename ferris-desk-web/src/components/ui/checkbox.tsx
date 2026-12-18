// Inline SVG icons from Lucide (https://lucide.dev), ISC License, Copyright (c) Lucide Icons and Contributors.
import type { ComponentProps } from "@solidjs/web"
import {
  Checkbox as SdkCheckbox,
  CheckboxIndicator as SdkCheckboxIndicator
} from "@ui-sdk/solid/checkbox"
import { omit } from "solid-js"

import { cn } from "@/lib/utils"
type SdkCheckboxProps = ComponentProps<typeof SdkCheckbox>
type CheckboxProps = Omit<
  SdkCheckboxProps,
  "class" | "checked" | "defaultChecked" | "onCheckedChange"
> & {
  class?: string
  /** Solid UI models a third state; the Desk never uses it. */
  checked?: boolean
  defaultChecked?: boolean
  onCheckedChange?: (checked: boolean) => void
}
const Checkbox = (props: CheckboxProps) => {
  const rest = omit(
    props,
    "class",
    "children",
    "checked",
    "defaultChecked",
    "onCheckedChange"
  )
  return (
    <SdkCheckbox
      {...rest}
      checked={props.checked}
      defaultChecked={props.defaultChecked}
      onCheckedChange={(state) => props.onCheckedChange?.(state === true)}
      class={cn(
        "flex size-4 items-center justify-center rounded-[4px] border border-input shadow-xs transition-shadow group-has-disabled/field:opacity-50 group-has-[:focus-visible]/field-label:ring-0 group-has-[:focus-visible]/field-label:not-data-checked:border-input focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 aria-invalid:border-destructive aria-invalid:ring-3 aria-invalid:ring-destructive/20 aria-invalid:aria-checked:border-primary dark:bg-input/30 dark:aria-invalid:border-destructive/50 dark:aria-invalid:ring-destructive/40 data-checked:border-primary data-checked:bg-primary data-checked:text-primary-foreground group-has-[:focus-visible]/field-label:data-checked:border-primary dark:data-checked:bg-primary group/checkbox peer relative shrink-0 outline-none data-disabled:cursor-not-allowed data-disabled:opacity-50",
        props.class
      )}
    >
      <SdkCheckboxIndicator class="[&>svg]:size-3.5">
        <svg
          width="24"
          height="24"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          stroke-width="2"
          stroke-linecap="round"
          stroke-linejoin="round"
          aria-hidden="true"
          class="group-data-indeterminate/checkbox:hidden"
        >
          <path d="M20 6 9 17l-5-5" />
        </svg>
        <svg
          width="24"
          height="24"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          stroke-width="2"
          stroke-linecap="round"
          stroke-linejoin="round"
          aria-hidden="true"
          class="hidden group-data-indeterminate/checkbox:block"
        >
          <path d="M5 12h14" />
        </svg>
      </SdkCheckboxIndicator>
    </SdkCheckbox>
  )
}
export { Checkbox, type CheckboxProps }
