import { rmSync, writeFileSync } from "node:fs"
import { createServer, type Socket } from "node:net"
import { join } from "node:path"
import { createInterface } from "node:readline"

import { macComputerUseSocketPath } from "@codevisor/automation/src/computer-use-provider.js"
import { onTestFinished } from "vitest"

import { parsed } from "./reading.js"

export type MacMessage = Readonly<Record<string, unknown>>

export type MacAnswer = (message: MacMessage) => unknown

export interface StandInMacApp {
  readonly heard: ReadonlyArray<MacMessage>
  readonly connections: () => number
  readonly opened: () => number
  readonly drop: () => void
}

const TOKEN = "stand-in-token"

export class MacRefusal extends Error {
  constructor(
    message: string,
    readonly code?: string
  ) {
    super(message)
  }
}

export const openMacApp = async (data: string, answer: MacAnswer): Promise<StandInMacApp> => {
  const heard: Array<MacMessage> = []
  const sockets = new Set<Socket>()
  let opened = 0
  const app = createServer((socket) => {
    opened += 1
    sockets.add(socket)
    socket.once("close", () => sockets.delete(socket))
    socket.on("error", () => undefined)
    serve(socket, heard, answer)
  })
  const path = macComputerUseSocketPath(data)
  writeFileSync(join(data, "computer-use-token"), `${TOKEN}\n`)
  await new Promise<void>((resolve) => app.listen(path, resolve))
  const drop = () => {
    for (const socket of sockets) socket.destroy()
  }
  onTestFinished(() => {
    drop()
    app.close()
    rmSync(path, { force: true })
  })
  return { heard, connections: () => sockets.size, opened: () => opened, drop }
}

const serve = (socket: Socket, heard: Array<MacMessage>, answer: MacAnswer): void => {
  let isKnown = false
  const lines = createInterface({ input: socket })
  lines.on("line", (line) => {
    const message = parsed<MacMessage>(line)
    const say = (reply: Record<string, unknown>) =>
      socket.write(`${JSON.stringify({ id: message["id"], ...reply })}\n`)
    if (!isKnown) {
      isKnown = message["type"] === "authenticate" && message["token"] === TOKEN
      say(isKnown ? { result: "authenticated" } : { error: "Authentication failed" })
      return
    }
    heard.push(message)
    void Promise.resolve()
      .then(() => answer(message))
      .then(
        (result) => say({ result }),
        (cause: Error) => say({ error: cause.message, code: (cause as MacRefusal).code })
      )
  })
}
