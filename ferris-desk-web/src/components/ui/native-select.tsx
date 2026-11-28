// The Desk's custom select.
//
// The API intentionally mirrors a native <select> (`value`/`onChange` with
// `event.currentTarget.value`, `<option>` children, `name`, `required`,
// `disabled`) because metadata, filters and forms already speak that shape.
// The visible control is a dropdown, not the platform menu: a hidden native
// select remains the form value and the source of the option list, while the
// button and popup are Desk UI and follow the theme.
import { createEffect, createSignal, For, onCleanup, onSettled, Show } from "solid-js"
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
  let native: HTMLSelectElement | undefined
  const [options, setOptions] = createSignal<SelectOption[]>([])
  const [selected, setSelected] = createSignal(String(props.value ?? ""))

  const sync = (): void => {
    if (native === undefined) {
      return
    }
    setOptions(
      Array.from(native.options).map((option) => ({
        value: option.value,
        label: option.label || option.textContent || option.value,
        disabled: option.disabled,
      })),
    )
    setSelected(native.value)
  }

  onSettled(() => {
    sync()
    if (native === undefined) {
      return
    }
    // Filter fields/options are reactive (`For`/`Show`); mirror any native
    // option mutation without assuming a particular children shape.
    const observer = new MutationObserver(() => sync())
    observer.observe(native, {
      childList: true,
      characterData: true,
      subtree: true,
      attributes: true,
    })
    onCleanup(() => observer.disconnect())
  })

  // A controlled value from the caller wins; an uncontrolled select keeps the
  // browser's first-option choice.
  createEffect(
    () => props.value,
    (value) => {
      if (native === undefined || value === undefined) {
        return
      }
      const next = String(value)
      if (native.value !== next) {
        native.value = next
      }
      setSelected(native.value)
    },
  )

  const currentLabel = (): string =>
    options().find((option) => option.value === selected())?.label ?? ""

  const choose = (option: SelectOption): void => {
    if (option.disabled || native === undefined) {
      return
    }
    native.value = option.value
    native.dispatchEvent(new Event("change", { bubbles: true }))
    setSelected(option.value)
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
      <select
        ref={(element) => (native = element)}
        data-slot="native-select"
        aria-hidden="true"
        tabindex="-1"
        class="sr-only"
        name={props.name}
        required={props.required}
        disabled={props.disabled}
        value={props.value}
        onChange={props.onChange}
        onInput={props.onInput}
      >
        {props.children}
      </select>

      <DropdownMenu>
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
