/**
 * The one row of the settings dialog: a label, its help text and the toggle.
 * The dialog and its draft state stay in `notifications-panel.tsx`.
 */

import type { JSX } from "@solidjs/web";

import { Switch } from "@/components/ui/switch";

export function SettingsToggle(props: {
  label: string;
  help: string;
  checked: boolean;
  onCheckedChange: (checked: boolean) => void;
}): JSX.Element {
  return (
    <div class="flex items-center justify-between gap-4 rounded-lg border border-border/60 p-3">
      <div class="flex min-w-0 flex-col gap-0.5">
        <span class="text-sm font-medium">{props.label}</span>
        <span class="text-xs text-muted-foreground">{props.help}</span>
      </div>
      <Switch
        aria-label={props.label}
        checked={props.checked}
        onCheckedChange={props.onCheckedChange}
      />
    </div>
  );
}
