
/**
 * The state the shell shows when a wasm artifact is not on disk.
 *
 * This is a first-class screen, not an exception: the core is a cargo build,
 * the shell is a Vite build, and starting the shell before the artifact exists
 * is a normal part of the loop. The exact commands are derived from the
 * feature, so the message cannot drift from the module loader.
 */

import { For, Show } from "solid-js";

import { Button } from "@/components/ui/button";
import { artifactInstructions, type WasmFailure } from "@/lib/wasm";

export interface MissingArtifactProps {
  failure: WasmFailure;
}

export function MissingArtifact(props: MissingArtifactProps) {
  const feature = () => props.failure.feature;
  return (
    <div
      class="flex items-start gap-2 rounded-lg border border-warning/50 bg-warning/10 px-3 py-2 text-sm text-foreground"
      role="alert"
    >
      <div class="min-w-0 break-words">
        <p class="text-lg font-semibold leading-none">The {feature()} engine is not built yet</p>
        <p class="text-sm text-muted-foreground">
          <code>{props.failure.url}</code> could not be loaded, so this page cannot
          open the wasm handle. Build the artifact and reload. Both commands run
          inside the project container, from the repository root:
        </p>
        <div class="mt-2 flex flex-col items-start gap-1">
          <For each={artifactInstructions(feature())}>
            {(command) => (
              <code class="max-w-full overflow-x-auto rounded bg-muted px-1 py-0.5 font-mono text-xs">
                {command}
              </code>
            )}
          </For>
        </div>
        <Show when={props.failure.reason === "init"}>
          <p class="text-sm text-muted-foreground">
            The module was served but failed to initialize:{" "}
            <span class="min-w-0 break-words">{props.failure.detail}</span>
          </p>
        </Show>
        <Show when={props.failure.reason === "missing"}>
          <p class="text-sm text-muted-foreground">
            The dev server serves <code>../pkg/</code> at <code>/pkg/</code>; the
            production build copies it into <code>dist/pkg/</code>. If the files
            exist, check the artifact name matches <code>desk_{feature()}.js</code>.
          </p>
        </Show>
        <div class="flex min-w-0 flex-wrap items-center gap-2">
          <Button variant="outline" onClick={() => window.location.reload()}>
            Reload after building
          </Button>
        </div>
      </div>
    </div>
  );
}
