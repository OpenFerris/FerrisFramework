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
    <div class="fd-banner" data-level="warning" role="alert">
      <div>
        <p class="fd-empty__title">The {feature()} engine is not built yet</p>
        <p class="fd-empty__body">
          <code>{props.failure.url}</code> could not be loaded, so this page cannot
          open the wasm handle. Build the artifact and reload. Both commands run
          inside the project container, from the repository root:
        </p>
        <For each={artifactInstructions(feature())}>
          {(command) => <code class="fd-code">{command}</code>}
        </For>
        <Show when={props.failure.reason === "init"}>
          <p class="fd-empty__body">
            The module was served but failed to initialize:{" "}
            <span class="fd-banner__detail">{props.failure.detail}</span>
          </p>
        </Show>
        <Show when={props.failure.reason === "missing"}>
          <p class="fd-empty__body">
            The dev server serves <code>../pkg/</code> at <code>/pkg/</code>; the
            production build copies it into <code>dist/pkg/</code>. If the files
            exist, check the artifact name matches <code>desk_{feature()}.js</code>.
          </p>
        </Show>
        <div class="fd-page__actions">
          <Button variant="outline" onClick={() => window.location.reload()}>
            Reload after building
          </Button>
        </div>
      </div>
    </div>
  );
}
