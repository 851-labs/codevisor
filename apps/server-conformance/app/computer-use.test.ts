import { mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { dirname, join } from "node:path"

import { describe, expect, it, vi } from "vitest"

import { shaped } from "./reading.js"
import { type MacAnswer, type MacMessage, MacRefusal, openMacApp } from "./stand-in-mac-app.js"
import { PATIENCE, startMachine } from "./tool-machine.js"

const TOOLS =
  "const computer = new Proxy({}, { get: (_, name) => (args) => machines.current.tools[`computer.${name}`](args ?? {}) });"

const reply = (value: unknown) => ({ content: [{ type: "text", text: JSON.stringify(value) }] })
const window = { snapshotId: "s1", windowId: 42, text: "1 AXWindow Music" }
const picture = {
  type: "image",
  data: Buffer.from("pixels").toString("base64"),
  mimeType: "image/png"
}

const openMac = async (answer: MacAnswer = () => reply(window)) => {
  const machine = await startMachine()
  const data = dirname(machine.services.attachments.root)
  const mac = await openMacApp(data, answer)
  const chat = (await machine.newChat("Fix the player")).id
  const opened = await machine.toolsOf(chat)
  const tools = {
    execute: (code: string) => opened.execute(`${TOOLS}${code}`),
    result: (code: string) => opened.result(`${TOOLS}${code}`)
  }
  const used = () => mac.heard.filter(({ type }) => type === "tool").map(({ tool }) => tool)
  return { machine, data, mac, chat, tools, used }
}

const pageOf = async ({ machine, chat }: Awaited<ReturnType<typeof openMac>>) =>
  shaped<{
    readonly pendingQuestion?: {
      questionId: string
      questions: Array<{ id: string; presentation: string }>
    }
  }>(await machine.get(`/v1/sessions/${chat}/transcript`))

const questionIn = (open: Awaited<ReturnType<typeof openMac>>) =>
  vi.waitFor(async () => {
    const { pendingQuestion } = await pageOf(open)
    expect(pendingQuestion).toBeDefined()
    return pendingQuestion!
  }, PATIENCE)

const untilAllowed = () => {
  let isAllowed = false
  return {
    allow: () => (isAllowed = true),
    answer: () => {
      if (!isAllowed) throw new MacRefusal("Accessibility is off", "accessibilityRequired")
      return reply(window)
    }
  }
}

describe("Computer Use on a Mac", () => {
  it("passes an agent's action to the app, named after the chat", async () => {
    const { mac, tools, chat } = await openMac(() =>
      reply({ ...window, resolvedApp: { id: "com.apple.Music", name: "Music" } })
    )
    expect(
      (await tools.result(`return computer.get_app_state({ app: "Music" })`)).result
    ).toMatchObject(window)
    expect(mac.heard).toEqual([
      {
        id: expect.any(String),
        type: "tool",
        sessionId: chat,
        agentLabel: "Fix the player",
        tool: "get_app_state",
        arguments: { app: "Music" },
        budgetMs: expect.any(Number)
      }
    ])
  })

  it("keeps one connection for a chat and reopens it after the app restarts", async () => {
    const { mac, tools } = await openMac()
    await tools.result(`await computer.list_apps(); return computer.list_apps()`)
    expect(mac.opened()).toBe(1)
    mac.drop()
    await vi.waitFor(() => expect(mac.connections()).toBe(0), PATIENCE)
    await vi.waitFor(() => tools.result(`return computer.list_apps()`), PATIENCE)
    expect(mac.opened()).toBe(2)
  })

  it("tells the app when a turn ends and when the chat is deleted", async () => {
    const { machine, mac, tools, chat } = await openMac()
    await tools.result(`return computer.list_apps()`)
    const said = (type: string) =>
      mac.heard.filter((message: MacMessage) => message["type"] === type)
    await machine.ask(chat, "again")
    await vi.waitFor(
      () =>
        expect(said("finishTurn")).toEqual([
          { id: expect.any(String), type: "finishTurn", sessionId: chat }
        ]),
      PATIENCE
    )
    await fetch(`${machine.server.url}/v1/sessions/${chat}`, { method: "DELETE" })
    await vi.waitFor(() => expect(said("closeSession")).toHaveLength(1), PATIENCE)
    await vi.waitFor(() => expect(mac.connections()).toBe(0), PATIENCE)
  })

  it("refuses foreground input without a reason and arguments a tool doesn't have", async () => {
    const { mac, tools } = await openMac()
    const foreground = await tools.execute(
      `return computer.press_key({ app: "Music", key: "Return", delivery_mode: "foreground" })`
    )
    expect(foreground.content[0]?.text).toContain("Foreground delivery requires foreground_reason")
    const strange = await tools.execute(`return computer.list_apps({ colour: "red" })`)
    expect(strange.content[0]?.text).toContain("computer.list_apps does not accept `colour`")
    expect(mac.heard).toEqual([])
  })
})

describe("the permission question", () => {
  it("asks in the chat, then carries on once allowed", async () => {
    const mac = untilAllowed()
    const open = await openMac(mac.answer)
    const working = open.tools.result(`return computer.get_app_state({ app: "Music" })`)
    const question = await questionIn(open)
    expect(question.questionId).toMatch(/^browser-setup:/)
    expect(question.questions).toEqual([
      expect.objectContaining({
        id: "computer_use_permissions",
        presentation: "computerUsePermissions"
      })
    ])
    mac.allow()
    const answered = await open.machine.post(
      `/v1/sessions/${open.chat}/questions/${question.questionId}/answer`,
      {
        outcome: "answered",
        answers: { computer_use_permissions: { answers: ["Continue"] } }
      }
    )
    expect(answered.status).toBe(202)
    expect((await working).result).toMatchObject(window)
    expect((await pageOf(open)).pendingQuestion).toBeUndefined()
  })

  it("says so when the user declines", async () => {
    const open = await openMac(untilAllowed().answer)
    const working = open.tools.execute(`return computer.get_app_state({ app: "Music" })`)
    const { questionId } = await questionIn(open)
    await open.machine.post(`/v1/sessions/${open.chat}/questions/${questionId}/answer`, {
      outcome: "cancelled"
    })
    expect((await working).content[0]?.text).toContain(
      "The user didn't allow Computer Use on this Mac."
    )
    expect(open.used()).toEqual(["get_app_state"])
  })
})

describe("waiting for a screen", () => {
  it("looks again after each change and takes one picture at the end", async () => {
    let looks = 0
    const { mac, tools } = await openMac(({ tool, arguments: args }) => {
      if (tool === "await_change") return reply({ changed: true })
      looks += 1
      const state = reply({
        text: looks === 1 ? "1 AXWindow Music" : "2 AXMenuItem Add to Playlist"
      })
      return shaped<{ screenshot: boolean }>(args).screenshot
        ? { content: [...state.content, picture] }
        : state
    })
    const { result } = await tools.result(
      `return computer.wait_for({ app: "Music", role: "AXMenuItem", text: "Add to Playlist", screenshot: true })`
    )
    expect(result).toMatchObject({ matched: true })
    expect(
      mac.heard.map(({ tool, arguments: args }) => [
        tool,
        shaped<{ screenshot?: boolean }>(args).screenshot
      ])
    ).toEqual([
      ["get_app_state", false],
      ["await_change", undefined],
      ["get_app_state", false],
      ["get_app_state", true]
    ])
  })

  it("returns the last screen when nothing appears, and checks its arguments", async () => {
    const { tools } = await openMac(({ tool }) => {
      if (tool === "await_change") throw new MacRefusal("Changes aren't available")
      return reply(window)
    })
    const missed = await tools.result(
      `return computer.wait_for({ app: "Music", text: "Never", timeout_ms: 250 })`
    )
    expect(missed.result).toMatchObject({
      text: window.text,
      matched: false,
      waitError: "The requested state did not appear within 250ms"
    })
    const gone = await tools.result(
      `return computer.wait_for({ app: "Music", text: "Never", state: "absent", timeout_ms: 0 })`
    )
    expect(gone.result).toMatchObject({ matched: true })
    const refusals = await tools.result(`
      const wrong = [{}, { text: "" }, { text: "a", timeout_ms: 1.5 }, { text: "a", timeout_ms: 30001 }, { text: "a", state: "maybe" }]
      return Promise.all(wrong.map((more) => computer.wait_for({ app: "Music", ...more }).catch((error) => error.message)))`)
    expect(refusals.result).toEqual([
      expect.stringContaining("wait_for requires text or role"),
      expect.stringContaining("Wait conditions cannot be empty"),
      expect.stringContaining("timeout_ms must be 0–30000"),
      expect.stringContaining("timeout_ms must be 0–30000"),
      expect.stringContaining("state must be present or absent")
    ])
  })
})

const openRecorder = async (name: string) => {
  let path = ""
  const open = await openMac(() =>
    reply({ recordingId: "r", status: "stopped", file: { path, name: "fix.mp4" } })
  )
  const folder = join(open.data, "computer-use-recordings")
  mkdirSync(folder, { recursive: true })
  path = join(name === "fix.mp4" ? folder : open.data, name)
  writeFileSync(path, "a finished video")
  return open
}

describe("screen recordings", () => {
  it("attaches a finished video to the chat once", async () => {
    const { tools } = await openRecorder("fix.mp4")
    const { result } = await tools.result(
      `return [await computer.stop_recording({ recording_id: "r" }), await computer.recording_status({ recording_id: "r" })]`
    )
    const [first, second] = shaped<
      Array<{
        file: { path: string; fileId: string; sizeBytes: number }
        markdown: string
      }>
    >(result)
    expect(first).toMatchObject({ file: { mimeType: "video/mp4", name: "fix.mp4", sizeBytes: 16 } })
    expect(first?.markdown).toBe(`![Recording of the fix](<${first?.file.path}>)`)
    expect(readFileSync(first?.file.path ?? "", "utf8")).toBe("a finished video")
    expect(second).toEqual(first)
  })

  it("won't attach a file from outside the recordings folder", async () => {
    const { tools } = await openRecorder("private.mp4")
    const { result } = await tools.result(`return computer.stop_recording({ recording_id: "r" })`)
    expect(result).toMatchObject({
      attachmentError: "Error: Only completed Computer Use MP4 recordings can be attached"
    })
  })
})

describe("scripting an app", () => {
  it("keeps what a script defined for the next one, until it is reset", async () => {
    const { tools, used } = await openMac(({ tool }) =>
      tool === "get_app_state" ? reply(window) : reply({ done: true })
    )
    const cell = (code: string) =>
      tools.result(`return computer.js({ code: ${JSON.stringify(code)} })`)
    await cell(`var app = await computer.getApp("Music", { emit: false }); var count = 2`)
    expect((await cell(`await app.pressKey("Return"); count + 1`)).result).toBe(3)
    expect(used()).toEqual(["get_app_state", "press_key"])
    await tools.result(`return computer.reset()`)
    const after = await tools.execute(`return computer.js({ code: "count" })`)
    expect(after.content[0]?.text).toContain("count is not defined")
  })

  it("shows pictures and passes failures on", async () => {
    const { tools } = await openMac(({ tool }) => {
      if (tool === "press_key") throw new MacRefusal("The window is gone")
      return { content: [...reply(window).content, picture] }
    })
    const seen = await tools.execute(
      `return computer.js({ code: "await computer.getApp('Music')" })`
    )
    expect(seen.isError, JSON.stringify(seen.content)).toBeFalsy()
    expect(seen.content.some(({ type, data }) => type === "image" && data === picture.data)).toBe(
      true
    )
    const failed = await tools.execute(
      `return computer.js({ code: "var app = await computer.getApp('Music'); await app.pressKey('a')" })`
    )
    expect(failed.content[0]?.text).toContain("The window is gone")
    const nested = await tools.execute(
      `return computer.js({ code: "await globalThis.__codevisor_invokeTool('computer.js')" })`
    )
    expect(nested.content[0]?.text).toContain(
      "Only Computer Use actions and observations are available"
    )
  })
})

describe("offering Computer Use", () => {
  it("says to open the app, then connects once it is open", async () => {
    const machine = await startMachine()
    const computer = async () =>
      shaped<Array<{ id: string }>>(await machine.get("/v1/mcps")).find(
        ({ id }) => id === "computer"
      )
    expect(await computer()).toMatchObject({
      connectionState: "unavailable",
      detail: "Open the native Codevisor app to use Computer Use"
    })
    const mac = await openMacApp(dirname(machine.services.attachments.root), () => reply([]))
    expect(await computer()).toMatchObject({ connectionState: "connected" })
    const connected = await machine.post("/v1/mcps/computer/connect", {})
    expect(connected).toMatchObject({ status: 200, body: { connectionState: "connected" } })
    expect(mac.heard).toEqual([
      { id: expect.any(String), type: "tool", sessionId: "setup", tool: "list_apps", arguments: {} }
    ])
    await vi.waitFor(() => expect(mac.connections()).toBe(0), PATIENCE)
  })
})
