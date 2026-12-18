import { type ComponentProps } from "@solidjs/web"
import { omit } from "solid-js"

import { cn } from "@/lib/utils"

type TextareaProps = ComponentProps<"textarea"> & {
  /** Monospace face for code/JSON editors. */
  code?: boolean
}

const Textarea = (props: TextareaProps) => {
  const others = omit(props, "class", "rows", "code")
  return (
    <textarea
      data-slot="textarea"
      tabindex={props.readonly ? -1 : props.tabindex}
      onMouseDown={props.readonly ? (e: MouseEvent) => { e.preventDefault(); (e.currentTarget as HTMLTextAreaElement).select(); } : props.onMouseDown}
      class={cn(
        "rounded-md border border-input bg-transparent px-2.5 py-2 text-base shadow-xs transition-[color,box-shadow] focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 aria-invalid:border-destructive aria-invalid:ring-3 aria-invalid:ring-destructive/20 md:text-sm dark:bg-input/30 dark:aria-invalid:border-destructive/50 dark:aria-invalid:ring-destructive/40 flex min-h-16 w-full outline-none placeholder:text-muted-foreground disabled:cursor-not-allowed disabled:opacity-50 read-only:text-muted-foreground read-only:bg-muted/40 read-only:cursor-default read-only:caret-transparent read-only:focus-visible:ring-0 read-only:focus-visible:border-input",
        props.rows == null && "field-sizing-content",
        props.code && "font-mono text-xs",
        props.class
      )}
      rows={props.rows}
      {...others}
    />
  )
}

export { Textarea, type TextareaProps }
