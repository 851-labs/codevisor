import { spawn } from "node:child_process"
import { mkdirSync, writeFileSync } from "node:fs"
import { homedir } from "node:os"
import { join } from "node:path"
import { createInterface } from "node:readline"

import type { CallToolResult } from "@modelcontextprotocol/server"
import { WebSocket } from "ws"

import { parsed } from "../app/reading.js"
import { windowsProfile } from "../app/windows-browser.js"

interface Caller {
  readonly sessionId: string
  readonly projectId?: string
}

interface Viewer {
  readonly status: (status: {
    readonly state: string
    readonly title: string
    readonly url: string
  }) => void
  readonly frame: (data: string) => void
}

interface Reply {
  readonly id: number
  readonly result?: CallToolResult
}

const desk = process.env["CODEVISOR_BLOOD_TOOL_DESK"] ?? ""

export const makeBrowserUseProvider = (directory: string, _serverUrl: string) => {
  const home = join(directory, "home")
  mkdirSync(home, { recursive: true })
  const config = join(directory, "config.json")
  writeFileSync(
    config,
    JSON.stringify({
      id: "server-browser-test",
      host: "127.0.0.1",
      port: 0,
      kind: "local",
      dataDirectory: directory,
      databasePath: join(directory, "server.sqlite"),
      homeDirectory: home,
      tools: true
    })
  )
  const child = spawn(desk, [config], {
    stdio: ["pipe", "pipe", "inherit"],
    env: {
      ...(process.platform === "win32" ? windowsProfile(home) : {}),
      PATH: process.env["PATH"],
      TMPDIR: process.env["TMPDIR"],
      HOME: process.platform === "win32" ? home : homedir(),
      SHELL: process.platform === "win32" ? process.env["ComSpec"] : "/bin/sh"
    }
  })
  const waiting = new Map<number, (reply: Reply) => void>()
  const opened = Promise.withResolvers<string>()
  opened.promise.catch(() => undefined)
  const ended = new Promise<void>((resolve) => child.once("exit", () => resolve()))
  void ended.then(() => {
    opened.reject(new Error("The browser desk ended"))
    for (const answer of waiting.values())
      answer({ id: 0, result: failure("The browser desk ended") })
  })
  createInterface({ input: child.stdout }).on("line", (line) => {
    const address = /listening at (http:\/\/\S+)/.exec(line)?.[1]
    if (address !== undefined) {
      opened.resolve(address)
      return
    }
    const reply = parsed<Reply>(line)
    waiting.get(reply.id)?.(reply)
    waiting.delete(reply.id)
  })

  let last = 0
  const ask = (request: object): Promise<Reply> =>
    new Promise((resolve) => {
      last += 1
      waiting.set(last, resolve)
      child.stdin.write(`${JSON.stringify({ id: last, ...request })}\n`)
    })

  return {
    invoke: async (
      { sessionId, projectId }: Caller,
      tool: string,
      args: object
    ): Promise<CallToolResult> =>
      (await ask({ act: "call", chat: sessionId, project: projectId, tool, args })).result!,
    finishTurn: async (sessionId: string) =>
      void (await ask({ act: "finishTurn", chat: sessionId })),
    closeSession: async (sessionId: string) =>
      void (await ask({ act: "closeSession", chat: sessionId })),
    status: () => ({ backend: "systemChrome" }),
    subscribePreview: (sessionId: string, viewer: Viewer) =>
      watchPreview(opened.promise, sessionId, viewer),
    close: async () => {
      child.stdin.end()
      await ended
    }
  }
}

const failure = (text: string): CallToolResult => ({
  isError: true,
  content: [{ type: "text", text }]
})

const watchPreview = (address: Promise<string>, sessionId: string, viewer: Viewer) => {
  const socket = address.then((url) => {
    const open = new WebSocket(
      `${url.replace("http:", "ws:")}/v1/live-preview/socket?sessionId=${sessionId}`
    )
    open.on("message", (data: Buffer) => {
      const message = JSON.parse(data.toString())
      if (message.type === "status") viewer.status(message)
      if (message.type === "frame") viewer.frame(message.data)
    })
    return new Promise<WebSocket>((resolve) => open.once("open", () => resolve(open)))
  })
  const send = (message: object) => void socket.then((open) => open.send(JSON.stringify(message)))
  return {
    watch: (dimension: number) => send({ type: "watch", dimension }),
    unwatch: () => send({ type: "unwatch" }),
    close: () => void socket.then((open) => open.close())
  }
}
