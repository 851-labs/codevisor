import { onTestFinished } from "vitest"
import { WebSocket } from "ws"

import { parsed } from "./reading.js"

type Json = Readonly<Record<string, unknown>>

export interface PaneOptions {
  readonly id?: string
  readonly name?: string
  readonly reply?: Json
  readonly idleMs?: number
  readonly declines?: string
}

const SHOWING = { available: true, showing: true, focused: true }

export const openBrowserPane = async (
  serverUrl: string,
  chrome: string | undefined,
  { id = "mac-1", name = "Ada's Mac", reply = SHOWING, idleMs = 0, declines }: PaneOptions = {}
) => {
  const socket = new WebSocket(`${serverUrl.replace("http:", "ws:")}/v1/browser-use/host/socket`)
  const channels = new Map<string, WebSocket | undefined>()
  const asked: Array<string> = []
  const data = (channel: string, body: string) =>
    socket.send(`${JSON.stringify({ type: "data", channel })}\n${body}`)

  const open = (channel: string): void => {
    const browser = chrome === undefined ? undefined : new WebSocket(chrome)
    channels.set(channel, browser)
    browser?.on("error", () => undefined)
    browser?.on("message", (message: Buffer) => data(channel, message.toString()))
  }
  const answerHere = (channel: string, call: number, method: string): void => {
    asked.push(method)
    if (method === "Codevisor.connect")
      return data(channel, JSON.stringify({ id: call, result: reply }))
    if (method === "Codevisor.synchronizeCookies")
      return data(channel, JSON.stringify({ id: call, result: {} }))
    data(
      channel,
      JSON.stringify({ id: call, error: { code: -32601, message: `'${method}' wasn't found` } })
    )
  }
  const passOn = (channel: string, body: string): void => {
    const call = parsed<{ id: number; method: string }>(body)
    if (call.method.startsWith("Codevisor.")) return answerHere(channel, call.id, call.method)
    if (declines !== undefined)
      return data(
        channel,
        JSON.stringify({ id: call.id, error: { code: -32000, message: declines } })
      )
    const browser = channels.get(channel)
    if (browser === undefined)
      return data(channel, JSON.stringify({ id: call.id, result: { targetInfos: [] } }))
    if (browser.readyState === WebSocket.OPEN) browser.send(body)
    else browser.once("open", () => browser.send(body))
  }
  socket.on("message", (message: Buffer) => {
    const text = message.toString()
    const end = text.indexOf("\n")
    const header = parsed<{
      type: string
      channel: string
    }>(end < 0 ? text : text.slice(0, end))
    if (header.type === "open") open(header.channel)
    if (header.type === "data") passOn(header.channel, text.slice(end + 1))
    if (header.type === "close") channels.get(header.channel)?.terminate()
  })
  const closed = new Promise<number>((resolve) => socket.once("close", resolve))
  await new Promise<void>((resolve, reject) => {
    socket.once("open", resolve)
    socket.once("error", reject)
  })
  socket.send(JSON.stringify({ type: "hello", hostId: id, name, idleMs }))
  const leave = () => {
    socket.close()
    for (const browser of channels.values()) browser?.terminate()
  }
  onTestFinished(leave)
  return { asked, closed, leave, channels: () => channels.size }
}
