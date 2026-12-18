/**
 * Settings -> Security: the account's own controls.
 *
 * Five independent cards share one page: live sessions, password, the
 * read-only policy, API keys and two-factor authentication. Each owns its read,
 * its writes and its failure
 * state, so a refused endpoint never blanks a neighbouring card. A password
 * change invalidates the other sessions, so that card tells the session list to
 * re-read through `version`.
 *
 * Nothing here is faked: an endpoint that fails shows its own message and a
 * Retry. The single transport is `lib/effects.ts` via `./api`/`./security-api`.
 */

import { createSignal } from "solid-js";

import ApiKeysCard from "./ApiKeysCard";
import MfaCard from "./MfaCard";
import PasswordCard from "./PasswordCard";
import PasswordPolicyCard from "./PasswordPolicyCard";
import SessionsCard from "./SessionsCard";

export default function SecuritySection() {
  const [sessionsVersion, setSessionsVersion] = createSignal(0);

  const reloadSessions = (): void => {
    setSessionsVersion((current) => current + 1);
  };

  return (
    <div class="flex flex-col gap-4">
      <SessionsCard version={sessionsVersion()} />
      <PasswordCard onChanged={reloadSessions} />
      <PasswordPolicyCard />
      <ApiKeysCard />
      <MfaCard />
    </div>
  );
}
