import { mkdtempSync } from "node:fs"
import { createServer, type Socket } from "node:net"
import { tmpdir } from "node:os"
import { join } from "node:path"

import type { PromptInput } from "@codevisor/agent-runtime"
import { openEventJournal } from "@codevisor/runner/src/event-journal.js"
import type { RunnerTransport } from "@codevisor/runner/src/protocol.js"
import { acceptChannels } from "@codevisor/runner/src/resumable-channel.js"
import { makeEventDelivery } from "@codevisor/runner/src/runner-events.js"
import { hostRunner, type RunnerServices } from "@codevisor/runner/src/runner-host.js"
import { framedTransport } from "@codevisor/runner/src/wire-frames.js"
import type { CodevisorServerServices } from "@codevisor/server/src/server-context-types.js"
import type { TerminalManager, TerminalManagerService } from "@codevisor/terminal"

import { removeSoon } from "./removing.js"
import { runnerPipe } from "./windows-runner.js"

export interface FakeRunner {
  readonly socket: string
  readonly close: () => Promise<void>
}

const SAVING_PATIENCE_MS = 1_000
const LOADED_LOOK_MS = 3

export const hostFakeRunner = async (services: CodevisorServerServices): Promise<FakeRunner> => {
  const folder = mkdtempSync(join(tmpdir(), "cvr-"))
  const socket = process.platform === "win32" ? runnerPipe() : join(folder, "s")
  const journal = savingJournal(join(folder, "events"))
  const host = hostRunner(() => runnerServices(services), makeEventDelivery(journal))
  const channels = acceptChannels((channel) => {
    const served = host.serve(channel)
    publishLoadedSessions(services, channel)
    return served
  })
  const sockets = new Set<Socket>()
  const listener = createServer((connection) => {
    sockets.add(connection)
    connection.once("close", () => sockets.delete(connection))
    channels.accept(framedTransport(connection))
  })
  await new Promise<void>((resolve) => listener.listen(socket, resolve))
  return {
    socket,
    close: async () => {
      channels.end()
      for (const connection of sockets) connection.destroy()
      await new Promise<void>((resolve) => listener.close(() => resolve()))
      journal.close()
      removeSoon(folder)
    }
  }
}

const publishLoadedSessions = (
  { agents }: CodevisorServerServices,
  channel: RunnerTransport
): void => {
  let published = "[]"
  const loadedSessions = () => {
    const known = agents.loadedAgentSessions()
    return agents.loadedAgentSessionIds().map(
      (sessionId) =>
        known.find((session) => session.sessionId === sessionId) ?? {
          sessionId,
          harnessId: "codex",
          resumable: true
        }
    )
  }
  const publish = (): void => {
    const sessions = loadedSessions()
    published = JSON.stringify(sessions)
    channel.send({ type: "loaded", sessions })
  }
  const publishChange = (): void => {
    if (JSON.stringify(loadedSessions()) !== published) publish()
  }
  const look = setInterval(publishChange, LOADED_LOOK_MS)
  const unhook = afterAgentsEnd(agents, publish)
  channel.onClose(() => {
    clearInterval(look)
    unhook()
  })
}

const afterAgentsEnd = (agents: object, publish: () => void): (() => void) => {
  if (!("sinks" in agents) || !(agents.sinks instanceof Map)) return () => undefined
  const { sinks } = agents
  sinks.delete = (id: unknown) => {
    const ended = Map.prototype.delete.call(sinks, id)
    publish()
    return ended
  }
  sinks.clear = () => {
    Map.prototype.clear.call(sinks)
    publish()
  }
  return () => {
    Reflect.deleteProperty(sinks, "delete")
    Reflect.deleteProperty(sinks, "clear")
  }
}

const plainInput = (input: string | PromptInput): string | PromptInput => {
  if (typeof input === "string" || Object.keys(input).length > 1) return input
  return input.text
}

const runtimeOf = ({ agents }: CodevisorServerServices): CodevisorServerServices["agents"] =>
  new Proxy(agents, {
    get: (live, name) => {
      const { steer } = live
      if (name === "prompt") {
        return (sessionId: string, input: string | PromptInput) =>
          live.prompt(sessionId, plainInput(input))
      }
      if (name === "steer" && steer !== undefined) {
        return (sessionId: string, input: string | PromptInput, steerId?: string) =>
          steer(sessionId, plainInput(input), steerId)
      }
      return Reflect.get(live, name) as unknown
    }
  })

const restorable = (terminals: TerminalManagerService): TerminalManager => {
  if (canRestore(terminals)) return terminals
  throw new Error("These terminals cannot be restored")
}

const canRestore = (terminals: TerminalManagerService): terminals is TerminalManager =>
  "restoreTerminals" in terminals

const runnerServices = (services: CodevisorServerServices): RunnerServices => ({
  runtime: runtimeOf(services),
  terminals: restorable(services.terminal),
  saveTerminals: () => undefined,
  checkouts: {
    ...services.checkouts,
    chooseCloneDestination: (request) =>
      services.checkouts.chooseCloneDestination({
        ...request,
        baseFolder: process.env["CODEVISOR_REPOS_ROOT"] ?? request.baseFolder
      })
  },
  files: services.files
})

const savingJournal = (folder: string): ReturnType<typeof openEventJournal> => {
  const journal = openEventJournal(folder)
  const waiting = new Set<{ readonly seq: number; readonly done: () => void }>()
  return {
    ...journal,
    confirm: (seq) => {
      journal.confirm(seq)
      for (const waiter of waiting) if (waiter.seq <= seq) waiter.done()
    },
    accept: async (route, event, answers) => {
      await journal.accept(route, event, answers)
      const seq = journal.appended()
      if (journal.confirmed() >= seq) return
      await new Promise<void>((resolve) => {
        const waiter = {
          seq,
          done: () => {
            waiting.delete(waiter)
            clearTimeout(patience)
            resolve()
          }
        }
        const patience = setTimeout(waiter.done, SAVING_PATIENCE_MS)
        waiting.add(waiter)
      })
    }
  }
}
