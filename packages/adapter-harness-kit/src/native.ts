import {
  AgentRuntimeError,
  type HarnessAccountContext,
  type NdjsonTransport
} from "@codevisor/agent-runtime"
import { createWorkerPool } from "@lil-tech/harness-kit"
import { acpStream, initializeAcp, type AcpHandshake } from "@lil-tech/harness-kit/acp"
import { openClaudeCodeQuery as kitClaudeQuery } from "@lil-tech/harness-kit/claude-code"
import { createCodexClient, createCodexPool, type CodexClient } from "@lil-tech/harness-kit/codex"

import { digest } from "./references.js"

interface CodexLaunch {
  readonly command: string
  readonly cwd: string
  readonly env: NodeJS.ProcessEnv
  readonly disabledFeatures?: ReadonlyArray<string>
}

type OAuth = NonNullable<HarnessAccountContext["oauth"]>

const bindOAuth = (sources: Set<OAuth>, principal: string): OAuth => ({
  token: async (rejected) => {
    const source = sources.values().next().value
    if (source === undefined)
      throw new AgentRuntimeError({ operation: "authenticate", message: "Codex account closed" })
    const next = await source.token(rejected)
    if (next.accountId !== principal)
      throw new AgentRuntimeError({ operation: "authenticate", message: "Codex account changed" })
    return next
  }
})

const makeKitServerPool = <
  W extends { readonly stop: () => Promise<void>; readonly exited?: () => boolean }
>() => {
  const pool = createWorkerPool<W>(
    (server) => server.stop(),
    (server) => server.exited?.() === true
  )
  return {
    acquire: async (scope: string, start: () => Promise<W>) => {
      const lease = await pool.acquire(digest([scope]), start)
      return { server: lease.worker, release: () => lease.release() }
    }
  }
}

const makeKitCodexPool = () => {
  const accounts = new Map<string, Set<OAuth>>()
  const pool = createCodexPool()
  return async (
    launch: CodexLaunch,
    account: HarnessAccountContext | undefined,
    open: (oauth?: OAuth) => Promise<CodexClient>
  ) => {
    if (account?.beforeTurn || account?.forChat) return open()
    const oauth = account?.oauth
    const principal = (await oauth?.token())?.accountId
    if (oauth && !principal) return open()
    const key = digest([
      launch.command,
      launch.cwd,
      launch.disabledFeatures,
      account?.id,
      account?.profileKind,
      principal,
      Object.entries(launch.env).toSorted(([a], [b]) => a.localeCompare(b))
    ])
    if (!oauth || !principal) return pool.acquire(key, open)

    const sources = accounts.get(key) ?? new Set<OAuth>()
    const entry = { token: oauth.token.bind(oauth) }
    sources.add(entry)
    accounts.set(key, sources)
    const release = () => {
      if (sources.delete(entry) && !sources.size) accounts.delete(key)
    }
    try {
      const lease = await pool.acquire(key, () => open(bindOAuth(sources, principal)))
      lease.onClose(release)
      return {
        ...lease,
        killAndWait() {
          const exiting = lease.killAndWait?.()
          if (exiting) release()
          return exiting
        },
        close() {
          release()
          lease.close()
        },
        async closeAndWait() {
          release()
          await lease.closeAndWait?.()
        }
      }
    } catch (cause) {
      release()
      throw cause
    }
  }
}

const isFrame = (frame: unknown): frame is Record<string, unknown> =>
  frame !== null && typeof frame === "object" && !Array.isArray(frame)

const kitCodexClient = (transport: NdjsonTransport): CodexClient => {
  const onMessage =
    transport.onMessage ??
    ((handle: (frame: Record<string, unknown>) => void) =>
      transport.onLine((line) => {
        let frame: unknown
        try {
          frame = JSON.parse(line)
        } catch {
          return
        }
        if (isFrame(frame)) handle(frame)
      }))
  return createCodexClient({
    ...transport,
    onMessage,
    onNotificationError: (method, error) => {
      console.error(`Error handling codex notification ${method}`, error)
    }
  })
}

const kitAcpWire = {
  stream: acpStream,
  async initialize<T extends object>(handshake: AcpHandshake<T>): Promise<T> {
    return (await initializeAcp(handshake)).response
  }
}

const harnessKitSelection = (setting: string | undefined) => {
  const selected = new Set(setting?.split(",").map((key) => key.trim()))
  const enabled = (key: string) => selected.has("1") || selected.has(key)
  return {
    acp: enabled("acp"),
    claude: enabled("claude"),
    codex: enabled("codex") || selected.has("codex-shared"),
    shared: selected.has("codex-shared"),
    prototype: setting === "prototype"
  }
}

export {
  kitAcpWire,
  harnessKitSelection,
  kitClaudeQuery,
  kitCodexClient,
  makeKitCodexPool,
  makeKitServerPool
}
