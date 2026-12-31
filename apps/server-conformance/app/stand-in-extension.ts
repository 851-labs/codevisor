import { type ChildProcess, spawn } from "node:child_process"
import { readFileSync } from "node:fs"

import { onTestFinished } from "vitest"
import { WebSocket } from "ws"

import { parsed, shaped } from "./reading.js"

const framed = (message: unknown): Buffer => {
  const body = Buffer.from(JSON.stringify(message), "utf8")
  const header = Buffer.alloc(4)
  header.writeUInt32LE(body.length)
  return Buffer.concat([header, body])
}

const onFrames = (host: ChildProcess, hear: (message: unknown) => void): void => {
  let waiting = Buffer.alloc(0)
  host.stdout?.on("data", (data: Buffer) => {
    waiting = Buffer.concat([waiting, data])
    while (waiting.length >= 4 && waiting.length >= 4 + waiting.readUInt32LE(0)) {
      const length = waiting.readUInt32LE(0)
      hear(JSON.parse(waiting.subarray(4, 4 + length).toString("utf8")))
      waiting = waiting.subarray(4 + length)
    }
  })
}

interface Piece {
  readonly id: number
  readonly index: number
  readonly count: number
  readonly data: string
}

export const startExtension = async (manifest: string, chrome: string) => {
  const { path } = parsed<{ path: string }>(readFileSync(manifest, "utf8"))
  const browser = new WebSocket(chrome)
  await new Promise((resolve) => browser.once("open", resolve))
  const host = spawn(path, ["chrome-extension://caller/"], { stdio: ["pipe", "pipe", "inherit"] })
  const notices: Array<unknown> = []
  const pieces = new Map<number, Array<string>>()

  const hear = (text: string): void => {
    const { id, method } = parsed<{ id: number; method: string }>(text)
    if (!method.startsWith("Codevisor.")) return browser.send(text)
    const answer =
      method === "Codevisor.hello"
        ? { result: { protocol: 1 } }
        : { error: { code: -32601, message: "wasn't found" } }
    host.stdin.write(framed(JSON.stringify({ id, ...answer })))
  }
  const gather = ({ id, index, count, data }: Piece): void => {
    const held = pieces.get(id) ?? []
    held[index] = data
    pieces.set(id, held)
    if (held.filter((piece) => piece !== undefined).length === count) hear(held.join(""))
  }
  onFrames(host, (message) => {
    if (typeof message === "string") return hear(message)
    const notice = shaped<{ type?: string }>(message)
    if (notice.type === "chunk") return gather(shaped<Piece>(message))
    notices.push(message)
  })
  browser.on("message", (message: Buffer) => host.stdin.write(framed(message.toString())))
  const ended = new Promise<number | null>((resolve) => host.once("exit", resolve))
  const leave = () => {
    host.stdin.end()
    browser.terminate()
  }
  onTestFinished(leave)
  return { notices, ended, leave }
}
