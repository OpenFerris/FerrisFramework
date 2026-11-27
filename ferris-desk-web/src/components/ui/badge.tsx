import {
  dynamic,
  type JSX,
  type ComponentProps,
  type ValidComponent
} from "@solidjs/web"
import { cva, type VariantProps } from "class-variance-authority"
import { isStatic, omit } from "solid-js"

import { cn } from "@/lib/utils"

type PolymorphicProps<T extends ValidComponent, P> = Omit<
  P,
  "as" | "class" | "children"
> &
  Omit<
    ComponentProps<T>,
    keyof P | "as" | "class" | "children" | "onChange"
  > & {
    as?: T
    class?: string | undefined
    children?: JSX.Element
  }

const badgeVariants = cva(
  "group/badge h-5 gap-1 rounded-4xl border border-transparent px-2 py-0.5 text-xs font-medium transition-all has-data-[icon=inline-end]:pr-1.5 has-data-[icon=inline-start]:pl-1.5 [&>svg]:size-3! inline-flex w-fit shrink-0 items-center justify-center overflow-hidden whitespace-nowrap transition-colors focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50 aria-invalid:border-destructive aria-invalid:ring-destructive/20 dark:aria-invalid:ring-destructive/40 [&_svg]:pointer-events-none",
  {
    variants: {
      variant: {
        default: "bg-primary text-primary-foreground [a]:hover:bg-primary/80",
        secondary: "bg-secondary text-secondary-foreground [a]:hover:bg-secondary/80",
        destructive: "bg-destructive/10 text-destructive focus-visible:ring-destructive/20 dark:bg-destructive/20 dark:focus-visible:ring-destructive/40 [a]:hover:bg-destructive/20",
        outline: "border-border text-foreground [a]:hover:bg-muted [a]:hover:text-muted-foreground",
        accent: "bg-accent text-accent-foreground [a]:hover:bg-accent/80",
        muted: "bg-muted text-muted-foreground [a]:hover:bg-muted/80",
        success: "bg-success/15 text-success [a]:hover:bg-success/25",
        warning: "bg-warning/15 text-warning-foreground [a]:hover:bg-warning/25",
        info: "bg-info/15 text-info [a]:hover:bg-info/25",
        ghost: "hover:bg-muted hover:text-muted-foreground dark:hover:bg-muted/50",
        link: "text-primary underline-offset-4 hover:underline"
      },
      size: {
        default: "px-2 py-0.5 text-xs",
        sm: "px-1.5 py-0.5 text-[10px]",
        lg: "px-3 py-1 text-sm"
      }
    },
    defaultVariants: {
      variant: "default",
      size: "default"
    }
  }
)

type BadgeProps<T extends ValidComponent = "span"> = PolymorphicProps<
  T,
  ComponentProps<"span">
> &
  VariantProps<typeof badgeVariants> &
  Pick<ComponentProps<T>, "class">

const Badge = <T extends ValidComponent = "span">(props: BadgeProps<T>) => {
  const others = omit(props as BadgeProps, "class", "as", "variant", "size")
  const Comp = dynamic(() => props.as ?? "span", {
    static: isStatic(props, "as")
  })
  return (
    <Comp
      class={cn(badgeVariants({ variant: props.variant, size: props.size }), props.class)}
      data-slot="badge"
      data-variant={props.variant}
      {...others}
    />
  )
}

export { Badge, badgeVariants, type BadgeProps }
