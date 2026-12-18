/**
 * One collaboration row in the form sidebar: an icon, a label and the `+`
 * that opens just that surface.
 */

import { Button } from "@/components/ui/button";

import { FormIcon } from "../FormIcon";

export interface SidebarRowProps {
  icon: string;
  label: string;
  ariaLabel: string;
  /** A new document has no name: its collaboration writes would 404. */
  disabled?: boolean;
  /** Why the row is disabled (shown as the button's tooltip). */
  disabledReason?: string;
  onAdd: () => void;
}

export function SidebarRow(props: SidebarRowProps) {
  const tooltip = (): string =>
    props.disabled === true && props.disabledReason !== undefined
      ? props.disabledReason
      : props.ariaLabel;
  return (
    <div class="flex items-center justify-between gap-2">
      <span class="flex items-center gap-2 text-sm font-medium text-foreground">
        <FormIcon name={props.icon} class="size-4 text-muted-foreground" />
        {props.label}
      </span>
      <Button
        variant="ghost"
        size="icon-sm"
        class="size-7 text-muted-foreground hover:text-foreground max-md:size-10"
        aria-label={props.ariaLabel}
        title={tooltip()}
        disabled={props.disabled === true}
        onClick={() => props.onAdd()}
      >
        <FormIcon name="plus" class="size-4" />
      </Button>
    </div>
  );
}
