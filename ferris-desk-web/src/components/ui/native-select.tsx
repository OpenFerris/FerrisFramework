// The Desk's custom select.
//
// The API intentionally mirrors a native <select> (`value`/`onChange` with
// `event.currentTarget.value`, `<option>` children, `name`, `required`,
// `disabled`) because metadata, filters and forms already speak that shape.
// The visible control is a dropdown, not the platform menu: a hidden native
// select remains the form value and the source of the option list, while the
// button and popup are Desk UI and follow the theme.
import { createEffect, createSignal, For, onSettled, Show } from "solid-js"
import { type ComponentProps } from "@solidjs/web"

import { cn } from "@/lib/utils"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown"

type NativeSelectProps = Omit<ComponentProps<"select">, "size"> & {
  size?: "sm" | "default"
  /** Classes for the visible control when the wrapper needs different ones. */
  selectClass?: string
}

interface SelectOption {
  value: string
  label: string
  disabled: boolean
}

const NativeSelect = (props: NativeSelectProps) => {
  let optionHost: HTMLDivElement | undefined
  const [options, setOptions] = createSignal<SelectOption[]>([])
  const [open, setOpen] = createSignal(false)
  const [selected, setSelected] = createSignal(String(props.value ?? ""))

  const sync = (): void => {
    if (optionHost === undefined) {
      return
    }
    const next = Array.from(optionHost.querySelectorAll("option")).map((option) => ({
      value: option.value,
      label: option.label || option.textContent || option.value,
      disabled: option.disabled,
    }))
    setOptions(next)
    const current = selected()
    if (!next.some((option) => option.value === current)) {
      setSelected(next[0]?.value ?? "")
    }
  }

  onSettled(() => {
    sync()
    if (optionHost === undefined) {
      return
    }
    // Filter fields/options are reactive (`For`/`Show`); mirror any option
    // mutation without assuming a particular children shape. `onSettled` owns
    // its cleanup through the returned function, never `onCleanup`.
    const observer = new MutationObserver(() => sync())
    observer.observe(optionHost, {
      childList: true,
      characterData: true,
      subtree: true,
      attributes: true,
    })
    return () => observer.disconnect()
  })

  // A controlled value from the caller wins.
  createEffect(
    () => props.value,
    (value) => {
      if (value === undefined) {
        return
      }
      setSelected(String(value))
    },
  )

  const currentLabel = (): string =>
    options().find((option) => option.value === selected())?.label ?? ""

  const forwardChange = (value: string): void => {
    const handler = props.onChange as unknown
    if (typeof handler === "function") {
      (handler as (event: unknown) => void)({
        currentTarget: { value },
        target: { value },
      })
    } else if (Array.isArray(handler)) {
      for (const item of handler) {
        if (typeof item === "function") {
          (item as (event: unknown) => void)({
            currentTarget: { value },
            target: { value },
          })
        }
      }
    }
  }

  const choose = (option: SelectOption): void => {
    if (option.disabled) {
      return
    }
    setSelected(option.value)
    forwardChange(option.value)
    // The menu closes once the current press sequence has finished. Closing
    // synchronously makes the still-pending trigger press reopen it, which is
    // how the popup ends up stuck open inside a dialog.
    window.setTimeout(() => setOpen(false), 0)
  }

  const size = (): "sm" | "default" => props.size ?? "default"

  const forwardBlur = (event: FocusEvent): void => {
    const handler = props.onBlur as unknown
    if (typeof handler === "function") {
      (handler as (event: FocusEvent) => void)(event)
    } else if (Array.isArray(handler)) {
      for (const item of handler) {
        if (typeof item === "function") (item as (event: FocusEvent) => void)(event)
      }
    }
  }

  return (
    <div
      class={cn("group/select relative w-fit has-[select:disabled]:opacity-50", props.class)}
      data-size={size()}
      data-slot="native-select-wrapper"
    >
      <div
        ref={(element) => (optionHost = element)}
        data-slot="native-select"
        aria-hidden="true"
        class="hidden"
      >
        {props.children}
      </div>

      <DropdownMenu open={open()} onOpenChange={setOpen}>
        <DropdownMenuTrigger
          id={props.id}
          disabled={Boolean(props.disabled)}
          aria-label={props["aria-label"]}
          aria-describedby={props["aria-describedby"]}
          aria-invalid={props["aria-invalid"]}
          aria-required={props["aria-required"]}
          title={props.title}
          onBlur={forwardBlur}
          class={cn(
            "flex h-9 w-full min-w-0 items-center justify-between gap-2 rounded-md border border-input bg-transparent px-2.5 py-1 text-sm shadow-xs transition-[color,box-shadow] select-none hover:bg-muted/45 focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 disabled:pointer-events-none disabled:opacity-50 data-[size=sm]:h-8 data-[size=default]:h-9",
            props.selectClass ?? props.class,
          )}
          data-size={size()}
        >
          <span class={cn("min-w-0 flex-1 truncate text-left", currentLabel() === "" && "text-muted-foreground")}>
            {currentLabel()}
          </span>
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
            class="size-4 shrink-0 text-muted-foreground"
          >
            <path d="m6 9 6 6 6-6" />
          </svg>
        </DropdownMenuTrigger>

        <DropdownMenuContent align="start" class="max-h-72 min-w-44 overflow-y-auto">
          <For each={options()}>
            {(option) => (
              <DropdownMenuItem
                disabled={option.disabled}
                data-selected={option.value === selected() ? "true" : undefined}
                class={cn(
                  "pr-2",
                  option.value === selected() && "bg-accent text-accent-foreground",
                )}
                onSelect={() => choose(option)}
              >
                <span class="min-w-0 flex-1 truncate">{option.label}</span>
                <Show when={option.value === selected()}>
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
                    class="size-4 shrink-0"
                  >
                    <path d="m20 6 9 9-9 9" transform="translate(-5 -1)" />
                  </svg>
                </Show>
              </DropdownMenuItem>
            )}
          </For>
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  )
}

const NativeSelectOption = (props: ComponentProps<"option">) => (
  <option data-slot="native-select-option" {...props} />
)

const NativeSelectOptGroup = (props: ComponentProps<"optgroup">) => (
  <optgroup data-slot="native-select-optgroup" {...props} class={cn(props.class)} />
)

export {
  NativeSelect,
  NativeSelectOptGroup,
  NativeSelectOption,
  type NativeSelectProps,
}
