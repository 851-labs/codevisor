import { chmodSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { join } from "node:path"

import {
  archiveClipboard,
  type ClipboardMessage,
  TEXT_TYPE
} from "@codevisor/server/src/routes/vnc-clipboard.js"
import {
  fakeVNC,
  privateDirectory,
  writeDesktopConfig
} from "@codevisor/server/src/routes/vnc-test-support.js"
import { jsonRequest } from "@codevisor/server/src/test-support.js"
import { describe, expect, it, onTestFinished, vi } from "vitest"
import { WebSocket } from "ws"

import { parsed } from "./reading.js"
import { setForTest, startWithStandIns } from "./stand-in-server.js"
import { fileVNCDesktops } from "./vnc-desktops.js"

const PATIENCE = { timeout: 20_000, interval: 20 }
const identity = {
  workspaceId: "0b0f4a52-6a4f-4f0a-9a43-0d0b2f6d7c11",
  paneId: "0b0f4a52-6a4f-4f0a-9a43-0d0b2f6d7c12",
  viewerId: "0b0f4a52-6a4f-4f0a-9a43-0d0b2f6d7c13"
}

type Frame = Readonly<Record<string, unknown>> & { readonly message?: ClipboardMessage }

const shareDesktop = async (settings: Readonly<Record<string, unknown>> = {}) => {
  const vnc = await fakeVNC()
  const data = privateDirectory()
  const copied = join(privateDirectory(), "copied")
  mkdirSync(copied)
  writeDesktopConfig(data, { socket: vnc.socket, desktop: "xfce", display: 7, ...settings })
  setForTest("STAND_IN_CLIPBOARD", copied)
  const { server } = await startWithStandIns(["xclip", "python3"], {
    desktops: fileVNCDesktops(data)
  })
  const ask = (request: Readonly<Record<string, unknown>>) =>
    jsonRequest(server, "/v1/screen-sharing", {
      method: "POST",
      body: JSON.stringify({ version: 1, ...identity, ...request })
    })
  return { vnc, data, copied, server, ask, view: () => viewer(server.port) }
}

const viewer = async (port: number) => {
  const socket = new WebSocket(
    `ws://127.0.0.1:${port}/v1/screen-sharing/vnc/socket?displayId=vnc:desktop`
  )
  onTestFinished(() => socket.terminate())
  const frames: Frame[] = []
  const input: Buffer[] = []
  socket.on("message", (bytes: Buffer, isBinary) => {
    if (isBinary) input.push(bytes)
    else frames.push(parsed<Frame>(bytes.toString("utf8")))
  })
  const say = (frame: unknown) => socket.send(JSON.stringify(frame))
  const heard = (matches: (frame: Frame) => boolean) =>
    vi.waitFor(() => {
      const found = frames.find(matches)
      if (found === undefined) throw new Error(`Not heard in ${JSON.stringify(frames)}`)
      return found
    }, PATIENCE)
  await heard(({ type }) => type === "clipboard-host")
  return {
    socket,
    frames,
    input,
    say,
    heard,
    tell: (message: ClipboardMessage) => say({ type: "clipboard", version: 1, message }),
    hears: (name: string) =>
      heard(({ message }) => message !== undefined && name in message).then(
        ({ message }) => message!
      )
  }
}

const field = (message: ClipboardMessage, name: string): Readonly<Record<string, unknown>> =>
  (message as Readonly<Record<string, Readonly<Record<string, unknown>>>>)[name] ?? {}

describe("the clipboard of a shared Linux desktop", () => {
  it("places what a viewer copied on the desktop, through that desktop's own display", async () => {
    const { copied, view } = await shareDesktop()
    const mac = await view()
    const archive = archiveClipboard([[{ type: TEXT_TYPE, data: Buffer.from("héllo") }]])

    mac.tell({ begin: { id: "A", bytes: archive.length, richContent: true } })
    await mac.hears("ack")
    mac.tell({ chunk: { id: "A", index: 0, data: archive.toString("base64") } })
    mac.tell({ end: { id: "A" } })
    expect(field(await mac.hears("result"), "result")).toEqual({ id: "A" })
    expect(readFileSync(join(copied, "UTF8_STRING"), "utf8")).toBe("héllo")
    expect(
      new Set(
        readFileSync(`${copied}.log`, "utf8")
          .trim()
          .split("\n")
          .map((line) => line.split(" ")[0])
      )
    ).toEqual(new Set([":7"]))
  })

  it("offers what somebody copied on the desktop to a viewer that shares its clipboard", async () => {
    const { copied, view } = await shareDesktop()
    const mac = await view()
    mac.say({ type: "clipboard-viewer", version: 1, sharing: true })
    await new Promise((resolve) => setTimeout(resolve, 200))
    writeFileSync(join(copied, encodeURIComponent("text/html")), "<b>hi</b>")

    const { id, bytes } = field(await mac.hears("begin"), "begin")
    mac.tell({ ack: { id: String(id), nextIndex: 0 } })
    const chunk = field(await mac.hears("chunk"), "chunk")
    const archive = archiveClipboard([[{ type: "public.html", data: Buffer.from("<b>hi</b>") }]])
    expect(chunk).toEqual({ id, index: 0, data: archive.toString("base64") })
    expect(bytes).toBe(archive.length)
    mac.tell({ ack: { id: String(id), nextIndex: 1 } })
    await mac.hears("end")
    mac.tell({ result: { id: String(id) } })
  })

  it("says why there is nothing to paste", async () => {
    const { view } = await shareDesktop()
    const mac = await view()
    mac.tell({ read: { id: "R" } })
    expect(field(await mac.hears("result"), "result")).toEqual({
      id: "R",
      error: "The desktop's clipboard is empty or holds nothing a Mac can paste."
    })
  })

  it("refuses what a viewer without control sends", async () => {
    const { copied, view } = await shareDesktop()
    const [mac, other] = [await view(), await view()]
    mac.say({ type: "request", name: "Laptop" })
    await mac.heard(({ type }) => type === "granted")
    other.say({ type: "request", name: "Studio" })
    expect(await mac.heard(({ type }) => type === "revoked")).toEqual({
      type: "revoked",
      by: "Studio"
    })

    mac.tell({ begin: { id: "B", bytes: 20, richContent: true } })
    expect(field(await mac.hears("result"), "result")).toMatchObject({
      error: "Clipboard transfer was not requested or is too large."
    })
    expect(readdirSync(copied)).toEqual([])
  })
})

describe("a shared Linux desktop", () => {
  it("releases what a viewer held down when somebody else takes control", async () => {
    const { vnc, view } = await shareDesktop()
    const received: Buffer[] = []
    const [mac, other] = [await view(), await view()]
    vnc.connections[0]?.on("data", (bytes: Buffer) => received.push(bytes))
    mac.socket.send(Buffer.concat([Buffer.from("RFB 003.008\n"), Buffer.from([1, 1])]))
    mac.say({ type: "request", name: "Laptop" })
    await mac.heard(({ type }) => type === "granted")
    mac.socket.send(Buffer.from([4, 1, 0, 0, 0, 0, 0, 97]))
    mac.socket.send(Buffer.from([5, 1, 0, 9, 0, 8]))
    await vi.waitFor(() => expect(Buffer.concat(received).length).toBe(28), PATIENCE)

    other.say({ type: "request", name: "Studio" })
    await other.heard(({ type }) => type === "granted")
    await vi.waitFor(
      () =>
        expect([...Buffer.concat(received).subarray(28)]).toEqual([
          4, 0, 0, 0, 0, 0, 0, 97, 5, 0, 0, 9, 0, 8
        ]),
      PATIENCE
    )
  })

  it("hangs up on the desktop when its viewer leaves, and tells viewers when the desktop goes", async () => {
    const { vnc, data, view } = await shareDesktop()
    const first = await view()
    first.socket.close()
    await vi.waitFor(() => expect(vnc.connections[0]?.destroyed).toBe(true), PATIENCE)

    const second = await view()
    const ended = new Promise((resolve) =>
      second.socket.once("close", (code, reason) => resolve([code, reason.toString()]))
    )
    rmSync(join(data, "screen-sharing.json"))
    expect(await ended).toEqual([1011, "The desktop on this machine was removed."])
  })

  it("says that a desktop set up for an older Codevisor has to be set up again", async () => {
    const { ask, vnc } = await shareDesktop({ socket: undefined, port: 5901 })

    expect((await ask({ operation: "capabilities" })).body).toMatchObject({
      status: "failed",
      message:
        "This machine's desktop was set up for an older version of Codevisor. Set it up again to share it.",
      displays: []
    })
    expect(vnc.connections).toHaveLength(0)
  })

  it("won't share a desktop other accounts can reach", async () => {
    const { ask, vnc } = await shareDesktop()
    chmodSync(vnc.socket, 0o666)
    expect((await ask({ operation: "capabilities" })).body).toMatchObject({
      status: "failed",
      message: "Other accounts on this machine can reach its desktop, so Codevisor won't share it."
    })
    expect(
      (await ask({ operation: "setScale", displayId: "vnc:desktop", scale: 2 })).body
    ).toMatchObject({
      status: "error",
      message: "The desktop session isn't running"
    })
  })
})
