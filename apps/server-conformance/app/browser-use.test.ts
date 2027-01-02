import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs"
import { basename, join } from "node:path"

import { describe, expect, it, onTestFinished, vi } from "vitest"
import { WebSocket } from "ws"

import { BUILTIN, openMachine, openShop, textOf } from "./browser-machine.js"
import { parsed, shaped } from "./reading.js"
import { openBrowserPane } from "./stand-in-browser-pane.js"
import { startExtension } from "./stand-in-extension.js"
import { homeWithStandIns, setForTest } from "./stand-in-server.js"
import { chromeProgram, openThrowawayChrome, servePages } from "./throwaway-chrome.js"
import { PATIENCE } from "./tool-machine.js"
import { installWindowsChrome } from "./windows-browser.js"

const PAGES = {
  "/": `<title>Fixture</title><input id="note"><button onclick="this.textContent = 'Saved ' + document.getElementById('note').value">Save</button><input id="upload" type="file" onchange="document.title = this.files[0].name">`,
  "/second": `<title>Second</title><h1>Second page</h1>`
}
const watch = async (url: string, chat: string) => {
  const socket = new WebSocket(
    `${url.replace("http:", "ws:")}/v1/live-preview/socket?sessionId=${chat}`
  )
  const heard: Array<Record<string, unknown>> = []
  socket.on("message", (raw: Buffer) => heard.push(JSON.parse(raw.toString())))
  await new Promise((resolve) => socket.once("open", resolve))
  return {
    heard,
    send: (message: object) => socket.send(JSON.stringify(message)),
    close: () => socket.close()
  }
}

describe("choosing a browser", () => {
  it("asks for a choice, and says what each browser is like", async () => {
    const { tools } = await openMachine()
    const refused = textOf(await tools.execute(`return use("tabs", { action: "list" })`))
    expect(refused).toContain("No browser is selected for this chat.")
    const status = await tools.result(`return use("status")`)
    expect(status).toMatchObject({
      selected: null,
      managed: { state: "ready", visibleToUser: false },
      builtin: {
        state: "unavailable",
        macs: [],
        reason: expect.stringContaining("No Codevisor Mac app is connected to this server.")
      },
      extension: { machine: { machineId: "server-a" }, visibleToUser: false }
    })
  })

  it("names the Mac that can't show the chat", async () => {
    const { server, tools } = await openMachine()
    await openBrowserPane(server.url, undefined, { reply: { available: false } })
    const answer = textOf(await tools.execute(`${BUILTIN} return use("tabs", { action: "list" })`))
    expect(answer).toContain(
      "The built-in browser can't be reached, so nothing ran. The Codevisor app on Ada's Mac can't open this chat."
    )
  })

  it("says that the person declined, and doesn't suggest another browser", async () => {
    const { server, tools } = await openMachine()
    const declines = "Browser access was declined for this chat"
    await openBrowserPane(server.url, undefined, { declines })
    const answer = textOf(await tools.execute(`${BUILTIN} return use("tabs", { action: "list" })`))
    expect(answer).toContain(declines)
    expect(answer).not.toContain("pick another browser")
  })

  it("refuses arguments a browser tool doesn't have", async () => {
    const { tools } = await openMachine()
    expect(textOf(await tools.execute(`return use("tabs", { colour: "red" })`))).toContain(
      "browser.tabs does not accept `colour`"
    )
  })
})

describe.skipIf(chromeProgram === undefined)("the built-in browser", () => {
  it("opens a page and acts on it", async () => {
    const { tools, site } = await openShop(PAGES)
    const label = await tools.result(
      `${BUILTIN} return js(\`var tab = await browser.tabs.new(); await tab.playwright.expectNavigation(() => tab.goto("${site}/"), { waitUntil: "load" }); await tab.playwright.locator("#note").fill("hello"); await tab.playwright.getByRole("button", { name: "Save" }).click(); await tab.playwright.locator("button").textContent()\`)`
    )
    expect(label).toBe("Saved hello")
    expect(await tools.result(`return js("await tab.title()")`)).toBe("Fixture")
  })

  it("lists the tabs a failed call leaves open", async () => {
    const { tools, site } = await openShop(PAGES)
    const failed = await tools.execute(
      `${BUILTIN} await use("tabs", { action: "new", url: "${site}/second" }); throw new Error("lost my way")`
    )
    expect(failed.isError).toBe(true)
    expect(textOf(failed)).toContain("lost my way")
    expect(textOf(failed)).toMatch(
      /Browser Use tabs this session opened are still open\. .*\n- \S+ http:\/\/127\.0\.0\.1:\d+\/second/
    )
  })

  it("uploads files from the chat's folder only", async () => {
    const { folder, data, tools, site } = await openShop(PAGES)
    writeFileSync(join(folder, "report.txt"), "numbers")
    writeFileSync(join(data, "secret.txt"), "private")
    const upload = (path: string) =>
      tools.execute(
        `await js(\`var uploadTab = await browser.tabs.new(); await uploadTab.playwright.expectNavigation(() => uploadTab.goto("${site}/"), { waitUntil: "load" })\`); return use("playwright.setInputFiles", { locator: { css: "#upload" }, paths: [${JSON.stringify(path)}] })`
      )
    await tools.result(`${BUILTIN} return 1`)
    const uploaded = await upload("report.txt")
    expect(uploaded.isError, textOf(uploaded)).not.toBe(true)
    expect(await tools.result(`return js("await (await browser.tabs.selected()).title()")`)).toBe(
      "report.txt"
    )
    expect(textOf(await upload(join(data, "secret.txt")))).toContain(
      "Browser Use can only upload files from the current workspace"
    )
    expect(textOf(await upload("."))).toContain(
      "Browser Use can only upload files from the current workspace"
    )
    expect(textOf(await tools.execute(`return use("upload_files", { paths: [] })`))).toContain(
      "upload_files requires one or more workspace file paths"
    )
  })

  it("keeps a screenshot as a file and shows it to the agent", async () => {
    const { tools, site } = await openShop(PAGES)
    const answer = await tools.execute(
      `${BUILTIN} await use("tabs", { action: "new", url: "${site}/second" }); return use("screenshot", {})`
    )
    const image = answer.content.find(({ type }) => type === "image")
    expect(Buffer.from(image?.data ?? "", "base64").length).toBeGreaterThan(1_000)
    expect(JSON.parse(answer.content[0]?.text ?? "{}")).toMatchObject({
      result: { artifacts: [{ type: "artifact_ref", emitted: true }] }
    })
  })

  it("shows the agent's tab live while it works", async () => {
    const { server, chat, tools, site, ask } = await openShop(PAGES)
    const viewer = await watch(server.url, chat)
    await vi.waitFor(
      () =>
        expect(viewer.heard).toContainEqual({
          type: "status",
          state: "inactive",
          title: "",
          url: ""
        }),
      PATIENCE
    )
    viewer.send({ type: "watch", dimension: 640 })
    await tools.result(
      `${BUILTIN} await use("tabs", { action: "new", url: "${site}/second" }); return 1`
    )
    await vi.waitFor(
      () =>
        expect(viewer.heard).toContainEqual({
          type: "status",
          state: "active",
          title: "Second",
          url: `${site}/second`
        }),
      PATIENCE
    )
    const frame = await vi.waitFor(() => {
      const found = viewer.heard.find(({ type }) => type === "frame")
      expect(found).toBeDefined()
      return String(found!["data"])
    }, PATIENCE)
    expect(Buffer.from(frame, "base64").subarray(0, 3).toString("hex")).toBe("ffd8ff")
    expect(viewer.heard).toContainEqual({ type: "tool", tool: "browser" })
    await ask(chat, "again")
    await vi.waitFor(
      () => expect(viewer.heard.at(-1)).toMatchObject({ type: "status", state: "stopped" }),
      PATIENCE
    )
    viewer.close()
  })

  it("says the tabs were lost when the Mac app goes away", async () => {
    const { tools, pane, site } = await openShop(PAGES)
    await tools.result(`${BUILTIN} await use("tabs", { action: "new", url: "${site}/" }); return 1`)
    pane.leave()
    await pane.closed
    const answer = await vi.waitFor(async () => {
      const text = textOf(await tools.execute(`return use("tabs", { action: "list" })`))
      expect(text).toContain("disconnected")
      return text
    }, PATIENCE)
    expect(answer).toContain(
      "The Codevisor app on Ada's Mac disconnected, so this chat's built-in browser tabs were lost."
    )
  })
})

const EXTENSION = "chrome-extension://clemkifaacpllomplgomnkbeoiindbhl"

const connectSlowExtension = async (url: string) => {
  const socket = new WebSocket(`${url.replace("http:", "ws:")}/v1/browser-use/extension/socket`, {
    headers: { Origin: EXTENSION }
  })
  onTestFinished(() => socket.terminate())
  const released = Promise.withResolvers<void>()
  const asked = new Promise((resolve) => socket.once("message", resolve))
  socket.on("message", async (raw: Buffer) => {
    const { id } = parsed<{ id: number }>(raw.toString())
    await released.promise
    socket.send(JSON.stringify({ id, result: { targetInfos: [] } }))
  })
  await new Promise((resolve) => socket.once("open", resolve))
  return { socket, asked, answer: released.resolve }
}

const OPENS_CHROME = process.platform === "darwin" ? /com\.google\.Chrome/ : /chrome/

describe("connecting Chrome", () => {
  it("prepares the extension for the server's own address", async () => {
    const { server, data, get } = await openMachine()
    const extension = join(data, "browser", "extension")
    await vi.waitFor(
      () =>
        expect(readFileSync(join(extension, "relay-config.js"), "utf8")).toContain(
          "ws://127.0.0.1:"
        ),
      PATIENCE
    )
    expect(readFileSync(join(extension, "relay-config.js"), "utf8")).toContain(
      `/v1/browser-use/extension/socket`
    )
    expect(await get("/v1/browser-use")).toMatchObject({
      chromeConnected: false,
      extensionFlowSupported: true,
      developmentExtensionPath: extension
    })
    expect(await get("/v1/info")).toMatchObject({
      features: expect.arrayContaining(["live-preview-v1", "browser-host-v1"])
    })
    expect(
      (await fetch(`${server.url}/v1/browser-use/extension/elsewhere`, { method: "POST" })).status
    ).toBe(404)
  })

  it("keeps the newest Chrome connection when an older one answers late", async () => {
    const { server, get } = await openMachine()
    const older = await connectSlowExtension(server.url)
    await older.asked
    const newer = await connectSlowExtension(server.url)
    const olderClosed = new Promise((resolve) => older.socket.once("close", resolve))
    newer.answer()
    await vi.waitFor(
      async () => expect(await get("/v1/browser-use")).toMatchObject({ chromeConnected: true }),
      PATIENCE
    )
    older.answer()
    await olderClosed
    expect(newer.socket.readyState).toBe(WebSocket.OPEN)
    expect(await get("/v1/browser-use")).toMatchObject({ chromeConnected: true })
  })

  it.skipIf(chromeProgram === undefined)(
    "asks in the chat, and carries on once the extension connects",
    async () => {
      const home = homeWithStandIns(["open", "google-chrome-stable"])
      if (process.platform === "win32") {
        installWindowsChrome(home)
        setForTest("LOCALAPPDATA", home)
      }
      const { chat, tools, get, post } = await openMachine()
      const working = tools.result(`return use("request_extension_install")`)
      const questionNow = () =>
        vi.waitFor(async () => {
          const { pendingQuestion } = shaped<{
            pendingQuestion?: {
              questionId: string
              questions: Array<{
                id: string
                presentation: string
                options: Array<{ label: string }>
              }>
            }
          }>(await get(`/v1/sessions/${chat}/transcript`))
          expect(pendingQuestion).toBeDefined()
          return pendingQuestion!
        }, PATIENCE)
      const asked = await questionNow()
      expect(asked.questions[0]).toMatchObject({
        id: "browser_preference",
        presentation: "browserExtensionSetup"
      })
      const label = asked.questions[0]?.options[0]?.label
      await post(`/v1/sessions/${chat}/questions/${asked.questionId}/answer`, {
        outcome: "answered",
        answers: { browser_preference: { answers: [label] } }
      })
      await vi.waitFor(
        async () =>
          expect((await questionNow()).questions[0]).toMatchObject({
            presentation: "browserExtensionWaiting"
          }),
        PATIENCE
      )
      await vi.waitFor(
        () => expect(readFileSync(join(home, "opened.txt"), "utf8")).toMatch(OPENS_CHROME),
        PATIENCE
      )
      await post(`/v1/sessions/${chat}/questions/${(await questionNow()).questionId}/answer`, {
        outcome: "cancelled"
      })
      expect(await working).toEqual({ outcome: "dismissed" })
    }
  )

  it.skipIf(process.platform === "win32")("tells a browser that was installed later", async () => {
    const home = homeWithStandIns([])
    setForTest("BLOOD_SERVER_INSTALLS_NATIVE_HOST", "1")
    const { get } = await openMachine()
    const ofChrome =
      process.platform === "darwin"
        ? "Library/Application Support/Google/Chrome"
        : ".config/google-chrome"
    const manifest = join(home, ofChrome, "NativeMessagingHosts", "com.codevisor.host.json")
    await get("/v1/browser-use")
    expect(existsSync(manifest)).toBe(false)
    mkdirSync(join(home, ofChrome), { recursive: true })
    await get("/v1/browser-use")
    expect(existsSync(manifest)).toBe(true)
  })

  it.skipIf(chromeProgram === undefined)("works through the helper Chrome starts", async () => {
    const home = homeWithStandIns([])
    const manifests = join(home, "NativeMessagingHosts")
    setForTest("BLOOD_SERVER_INSTALLS_NATIVE_HOST", "1")
    setForTest("CODEVISOR_NATIVE_MESSAGING_DIRS", manifests)
    const { server, data, get, tools } = await openMachine()
    const manifest = join(manifests, "com.codevisor.host.json")
    await vi.waitFor(() => expect(existsSync(manifest)).toBe(true), PATIENCE)
    const host = parsed<{ path: string }>(readFileSync(manifest, "utf8"))
    const folder = join(data, "browser", "native-host")
    if (process.platform === "win32")
      expect(basename(host.path)).toMatch(/^com\.codevisor\.host-[a-f0-9]{16}\.exe$/)
    expect(host).toEqual({
      name: "com.codevisor.host",
      description: "Connects the Codevisor Chrome extension to the Codevisor app.",
      path: join(folder, process.platform === "win32" ? basename(host.path) : "com.codevisor.host"),
      type: "stdio",
      allowed_origins: ["chrome-extension://clemkifaacpllomplgomnkbeoiindbhl/"]
    })
    if (process.platform !== "win32")
      expect(statSync(join(folder, "secret")).mode & 0o777).toBe(0o600)
    writeFileSync(
      join(data, "server-port.json"),
      JSON.stringify({ port: Number(new URL(server.url).port) })
    )

    const site = await servePages(PAGES)
    const extension = await startExtension(manifest, await openThrowawayChrome())
    await vi.waitFor(
      async () => expect(await get("/v1/browser-use")).toMatchObject({ chromeConnected: true }),
      PATIENCE
    )
    expect(extension.notices).toEqual([{ type: "hello", version: 1 }, { type: "connected" }])
    const title = await tools.result(
      `await use("use_backend", { backend: "extension" }); return js(\`var tab = await browser.tabs.new(); await tab.playwright.expectNavigation(() => tab.goto("${site}/second"), { waitUntil: "load" }); await tab.title()\`)`
    )
    expect(title).toBe("Second")
    extension.leave()
    expect(await extension.ended).toBe(0)
    await vi.waitFor(
      async () => expect(await get("/v1/browser-use")).toMatchObject({ chromeConnected: false }),
      PATIENCE
    )
    expect(textOf(await tools.execute(`return use("tabs", { action: "list" })`))).toContain(
      "is not connected to Codevisor"
    )
  })
})
