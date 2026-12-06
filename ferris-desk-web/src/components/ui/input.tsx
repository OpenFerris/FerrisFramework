import { type ComponentProps } from "@solidjs/web"

import { cn } from "@/lib/utils"

type InputProps = ComponentProps<"input">

const Input = (props: InputProps) => { console.log("[INPUT] readonly=", props.readonly, "readOnly=", (props as any).readOnly); return (
  <input
    data-slot="input"
    {...props}
    tabindex={props.readonly ? -1 : props.tabindex}
    onMouseDown={props.readonly ? (e: MouseEvent) => { e.preventDefault(); (e.currentTarget as HTMLInputElement).select(); } : props.onMouseDown}
    class={cn(
      "h-10 rounded-lg border border-input bg-transparent px-2.5 py-1 text-base shadow-xs transition-[color,box-shadow] file:h-7 file:text-sm file:font-medium focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 aria-invalid:border-destructive aria-invalid:ring-3 aria-invalid:ring-destructive/20 md:text-sm dark:bg-input/30 dark:aria-invalid:border-destructive/50 dark:aria-invalid:ring-destructive/40 w-full min-w-0 outline-none file:inline-flex file:border-0 file:bg-transparent file:text-foreground placeholder:text-muted-foreground disabled:pointer-events-none disabled:cursor-not-allowed disabled:opacity-50 read-only:text-muted-foreground read-only:bg-muted/40 read-only:cursor-default read-only:caret-transparent read-only:focus-visible:ring-0 read-only:focus-visible:border-input",
      props.class
    )}
  />
  )
}

export { Input, type InputProps }


// The Desk imports its text controls from one module. These are the Solid UI
// implementations: `Select` is the native select (kept native because the
// metadata drives real `<option>` lists), and `Checkbox`/`Label` are the SDK
// primitives. New code may import the dedicated modules directly.
export { Textarea, type TextareaProps } from "./textarea"
export { NativeSelect as Select, type NativeSelectProps } from "./native-select"
export { Checkbox, type CheckboxProps } from "./checkbox"
export { Label } from "./label"
