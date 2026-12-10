import { dynamic, type ComponentProps, type ValidComponent } from "@solidjs/web"
import { cva, type VariantProps } from "class-variance-authority"
import { isStatic, omit } from "solid-js"

import { cn } from "@/lib/utils"
const buttonVariants = cva(
  "group/button rounded-lg border border-transparent bg-clip-padding text-sm font-medium focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 active:not-aria-[haspopup]:translate-y-px aria-invalid:border-destructive aria-invalid:ring-3 aria-invalid:ring-destructive/20 dark:aria-invalid:border-destructive/50 dark:aria-invalid:ring-destructive/40 [&_svg:not([class*='size-'])]:size-4 inline-flex shrink-0 items-center justify-center whitespace-nowrap transition-[color,background-color,border-color,box-shadow,transform] outline-none select-none disabled:pointer-events-none disabled:opacity-50 [&_svg]:pointer-events-none [&_svg]:shrink-0",
  {
    variants: {
      variant: {
        default: "bg-primary text-primary-foreground hover:bg-primary/80",
        outline: "border-border bg-background shadow-xs hover:bg-muted hover:text-foreground aria-expanded:bg-muted aria-expanded:text-foreground dark:border-input dark:bg-input/30 dark:hover:bg-input/50",
        secondary: "bg-secondary text-secondary-foreground hover:bg-[color-mix(in_oklch,var(--secondary),var(--foreground)_5%)] aria-expanded:bg-secondary aria-expanded:text-secondary-foreground",
        ghost: "hover:bg-muted hover:text-foreground aria-expanded:bg-muted aria-expanded:text-foreground dark:hover:bg-muted/50",
        destructive: "bg-destructive/10 text-destructive hover:bg-destructive/20 focus-visible:border-destructive/40 focus-visible:ring-destructive/20 dark:bg-destructive/20 dark:hover:bg-destructive/30 dark:focus-visible:ring-destructive/40",
        accent: "bg-accent text-accent-foreground hover:bg-accent/80",
        warning: "bg-warning text-warning-foreground hover:bg-warning/80",
        success: "bg-success text-success-foreground hover:bg-success/80",
        info: "bg-info text-info-foreground hover:bg-info/80",
        muted: "bg-muted text-muted-foreground hover:bg-muted/80",
        bordered: "border-border bg-background shadow-xs hover:bg-muted hover:text-foreground",
        link: "text-primary underline-offset-4 hover:underline"
      },
      size: {
        default: "h-9 gap-1.5 px-2.5 in-data-[slot=button-group]:rounded-md has-data-[icon=inline-end]:pr-2 has-data-[icon=inline-start]:pl-2",
        xs: "h-6 gap-1 rounded-[min(var(--radius-md),8px)] px-2 text-xs in-data-[slot=button-group]:rounded-md has-data-[icon=inline-end]:pr-1.5 has-data-[icon=inline-start]:pl-1.5 [&_svg:not([class*='size-'])]:size-3",
        sm: "h-8 gap-1 rounded-[min(var(--radius-md),10px)] px-2.5 in-data-[slot=button-group]:rounded-md has-data-[icon=inline-end]:pr-1.5 has-data-[icon=inline-start]:pl-1.5",
        lg: "h-10 gap-1.5 px-2.5 has-data-[icon=inline-end]:pr-2 has-data-[icon=inline-start]:pl-2",
        icon: "size-9",
        "icon-xs": "size-6 rounded-[min(var(--radius-md),8px)] in-data-[slot=button-group]:rounded-md [&_svg:not([class*='size-'])]:size-3",
        "icon-sm": "size-8 rounded-[min(var(--radius-md),10px)] in-data-[slot=button-group]:rounded-md",
        "icon-lg": "size-10",
        md: "h-9 gap-1.5 px-2.5 in-data-[slot=button-group]:rounded-md",
        mobile: "h-11 gap-2 rounded-full px-5 text-base",
        badge: "h-5 gap-1 rounded-4xl px-2 py-0.5 text-xs"
      }
    },
    defaultVariants: {
      variant: "default",
      size: "default"
    }
  }
)
type ButtonProps<T extends ValidComponent = "button"> = Omit<
  ComponentProps<NoInfer<T>>,
  "as" | "class" | "variant" | "size"
> &
  VariantProps<typeof buttonVariants> & {
    as?: T
    class?: string
  }

function Button<T extends ValidComponent = "button">(props: ButtonProps<T>) {
  const Comp = dynamic<ValidComponent>(() => props.as ?? "button", {
    static: isStatic(props, "as")
  })
  const rest = omit(props, "as", "class", "variant", "size")
  return (
    <Comp
      type={(props.as ?? "button") === "button" ? "button" : undefined}
      data-slot="button"
      data-variant={props.variant === undefined ? "default" : props.variant}
      data-size={props.size === undefined ? "default" : props.size}
      class={cn(
        buttonVariants({ variant: props.variant, size: props.size }),
        props.class
      )}
      {...rest}
    />
  )
}
export { Button, buttonVariants, type ButtonProps }
