import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { fileURLToPath } from "node:url"

import { makeClaudeProvider } from "@codevisor/adapter-claude"
import { makeCodexProvider } from "@codevisor/adapter-codex"
import { makeAgentRuntime, type AgentRuntimeService } from "@codevisor/agent-runtime"
import { onTestFinished } from "vitest"

import type { CodevisorServerServices } from "./server-context-types.js"
import type { RunningCodevisorServer } from "./server.js"
import { makeServices, run, startWithApp, tempDirs } from "./test-support.js"
import { asRecord, field, recordField } from "./unknown-values.js"

export interface ScriptedAgent {
  readonly harnessId: string
  readonly program: string
  readonly script: Readonly<Record<string, unknown>>
  readonly rightsOfMessages: (heard: ReadonlyArray<unknown>) => ReadonlyArray<unknown>
}

export interface ScriptedMachine {
  readonly folder: string
  readonly services: CodevisorServerServices
  readonly server: () => RunningCodevisorServer
  readonly restart: () => Promise<void>
  readonly rights: () => ReadonlyArray<unknown>
}

export const codex: ScriptedAgent = {
  harnessId: "codex",
  program: "codex",
  script: {
    models: [{ model: "gpt-a", displayName: "GPT A" }],
    turns: {
      "": [
        {
          notify: "turn/completed",
          params: { threadId: "$thread", turn: { id: "$turn", status: "completed" } }
        }
      ]
    }
  },
  rightsOfMessages: (heard) =>
    heard
      .filter((entry) => field(entry, "method") === "turn/start")
      .map((entry) => recordField(recordField(entry, "params"), "sandboxPolicy"))
      .flatMap((policy) => (policy.type === undefined ? [] : [policy.type]))
}

export const claudeCode: ScriptedAgent = {
  harnessId: "claude-code",
  program: "claude",
  script: {
    turns: {
      "": [
        { say: { type: "result", subtype: "success", is_error: false, result: "Done" } },
        { say: { type: "system", subtype: "session_state_changed", state: "idle" } }
      ]
    }
  },
  rightsOfMessages: (heard) => {
    let mode: unknown
    return heard.flatMap((entry) => {
      const launched = field(entry, "started")
      if (Array.isArray(launched)) mode = launched[launched.indexOf("--permission-mode") + 1]
      const request = recordField(entry, "request")
      if (request.subtype === "set_permission_mode") mode = request.mode
      return field(entry, "method") === "user" ? [mode] : []
    })
  }
}

export const startScriptedMachine = async (agent: ScriptedAgent): Promise<ScriptedMachine> => {
  const home = mkdtempSync(join(tmpdir(), "codevisor-scripted-"))
  tempDirs.push(home)
  const folder = join(home, "project")
  mkdirSync(folder)
  const env = scriptedEnvironment(home, agent)
  const { services } = await makeServices("server-a")
  const start = async () => {
    const agents = makeAgentRuntime({
      env,
      providerFactories: [makeCodexProvider, makeClaudeProvider]
    })
    return { agents, server: await startWithApp({ ...services, agents }) }
  }
  let running = await start()
  const stop = async () => {
    await run(running.server.close)
    await closeSessions(running.agents)
  }
  onTestFinished(() => closeSessions(running.agents))
  return {
    folder,
    services,
    server: () => running.server,
    restart: async () => {
      await stop()
      running = await start()
    },
    rights: () => agent.rightsOfMessages(heardBy(logIn(home)))
  }
}

const closeSessions = async (agents: AgentRuntimeService): Promise<void> => {
  for (const id of agents.loadedAgentSessionIds()) await run(agents.closeAgentSession(id))
}

const scriptedEnvironment = (home: string, { program, script }: ScriptedAgent) => {
  const programs = join(home, "bin")
  mkdirSync(programs)
  const standIn = fileURLToPath(
    new URL(`../../server-conformance/runner/fake-${program}.mjs`, import.meta.url)
  )
  const path = join(programs, program)
  const settings = `FAKE_AGENT_SCRIPT="${join(home, "script.json")}" FAKE_AGENT_LOG="${logIn(home)}"`
  writeFileSync(path, `#!/bin/sh\n${settings} exec "${process.execPath}" "${standIn}" "$@"\n`)
  chmodSync(path, 0o755)
  writeFileSync(join(home, "script.json"), JSON.stringify(script))
  return {
    PATH: `${programs}:/usr/bin:/bin`,
    HOME: home,
    CODEVISOR_DATA_DIR: join(home, "data")
  }
}

const logIn = (home: string): string => join(home, "log.jsonl")

const heardBy = (log: string): ReadonlyArray<unknown> => {
  if (!existsSync(log)) return []
  const lines = readFileSync(log, "utf8").split("\n").slice(0, -1)
  return lines.map((line) => asRecord(JSON.parse(line)))
}
