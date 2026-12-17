import { createHash, randomUUID } from "node:crypto"
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs"
import { join } from "node:path"

import { AgentRuntimeError } from "@codevisor/agent-runtime"
import type { SessionKey, SessionStore } from "@lil-tech/harness-kit"
import { Schema } from "effect"

interface References extends SessionStore {
  readonly create: (key: SessionKey) => void
  readonly validate: (key: SessionKey) => void
}

const decodeReference = Schema.decodeUnknownSync(
  Schema.NullOr(Schema.Struct({ agent: Schema.Literal("codex"), id: Schema.NonEmptyString }))
)

const digest = (value: unknown): string =>
  createHash("sha256").update(JSON.stringify(value)).digest("hex")

const openReferences = (dataDir: string, account: string): References => {
  const directory = join(dataDir, "harness-kit")
  const location = (key: SessionKey) =>
    join(directory, digest([account, key.agent, key.cwd, key.id]) + ".json")

  const read = (key: SessionKey) => {
    try {
      return decodeReference(JSON.parse(readFileSync(location(key), "utf8")))
    } catch {
      throw new AgentRuntimeError({
        operation: "loadSession",
        message:
          "Cannot restore this Harness Kit chat. Its saved Codex reference is missing or invalid."
      })
    }
  }

  return {
    create(key) {
      mkdirSync(directory, { recursive: true, mode: 0o700 })
      writeFileSync(location(key), "null", { flag: "wx", mode: 0o600 })
    },
    validate(key) {
      read(key)
    },
    load(key) {
      const ref = read(key)
      if (ref === null) rmSync(location(key))
      return ref
    },
    save(key, ref) {
      const path = location(key)
      const temporary = path + "." + randomUUID()
      try {
        writeFileSync(temporary, JSON.stringify(ref), { flag: "wx", mode: 0o600 })
        renameSync(temporary, path)
      } finally {
        rmSync(temporary, { force: true })
      }
    },
    delete(key) {
      rmSync(location(key), { force: true })
    }
  }
}

export { digest, openReferences }
