/**
 * The form surfaces' icon vocabulary.
 *
 * Glyphs come from the shared Lucide resolver in `src/app/icons.tsx`, so the
 * form, the list and the shell read metadata names the same way. The names are
 * the Leptos sidebar/top bar spellings (`user-plus`, `paperclip`, `tag`,
 * `share-2`, `printer`, `pencil`, `user-round`, `message-square`, `history`,
 * …). Colour still comes from the surrounding token class.
 */

import type { JSX } from "@solidjs/web";

import { Icon } from "@/app/icons";

export interface FormIconProps {
  name: string;
  class?: string;
}

export function FormIcon(props: FormIconProps): JSX.Element {
  return <Icon name={props.name} class={props.class} />;
}
