import type { SandboxAdapter, SandboxProviderId } from "@codevisor/sandboxes/core"

import { transcriptBackups } from "../chats/transcript-backups.js"
import type { CloudEnv } from "../env.js"
import type { ArchiveObjects } from "./archive-parts.js"
import { SandboxFailure } from "./errors.js"
import { parseMasterKeys, secretBox, type SecretBox } from "./secret-box.js"
import { sandboxStore, type SandboxStore } from "./store.js"
import type { SignInCrypto } from "./tokens.js"

export interface SandboxClock {
  readonly now: () => number
  readonly sleep: (ms: number) => Promise<void>
}

export interface SandboxRuntime {
  readonly archiveObjects?: ArchiveObjects | undefined
  readonly adapters: ReadonlyArray<SandboxAdapter>
  readonly detach: (work: Promise<unknown>) => void
  readonly clock: SandboxClock
  readonly newId: () => string
  readonly signIns?: SignInCrypto
}

export interface SandboxServices {
  readonly transcripts?: ReturnType<typeof transcriptBackups> | undefined
  readonly store: SandboxStore
  readonly runtime: SandboxRuntime
  readonly adapter: (id: SandboxProviderId) => SandboxAdapter | undefined
}

const boxes = new Map<string, SecretBox>()

const boxFor = (configured: string | undefined): SecretBox => {
  const key = configured ?? ""
  const cached = boxes.get(key)
  if (cached !== undefined) return cached
  const box = secretBox(parseMasterKeys(configured))
  boxes.set(key, box)
  return box
}

export const sandboxServices = (env: CloudEnv): SandboxServices => {
  const runtime = env.sandboxRuntime
  if (runtime === undefined) {
    throw new SandboxFailure(503, "Sandboxes aren't available on this Codevisor Cloud")
  }
  const box = boxFor(env.SANDBOX_SECRETS_KEY)
  return {
    transcripts: runtime.archiveObjects
      ? transcriptBackups(env.DB, runtime.archiveObjects, box)
      : undefined,
    store: sandboxStore(env.DB, box, runtime.clock.now),
    runtime,
    adapter: (id) => runtime.adapters.find((adapter) => adapter.definition.id === id)
  }
}
