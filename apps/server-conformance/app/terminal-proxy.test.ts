import { type ChildProcess, spawn } from "node:child_process"
import { resolve } from "node:path"
import { stripVTControlCharacters } from "node:util"

import {
  jsonRequest,
  makeServices,
  startWithApp,
  tempDirs
} from "@codevisor/server/src/test-support.js"
import * as pty from "node-pty"
import { describe, expect, it, onTestFinished, vi } from "vitest"

import { shaped } from "./reading.js"
import { temporaryHome } from "./stand-in-server.js"

const SOON = { timeout: 7_000, interval: 25 }
const pathOf = (path: string) => resolve(import.meta.dirname, path)

const windows = process.platform === "win32"
const stopFlags = windows ? ["--close-on-eof", "true"] : []
const stop = (child: ChildProcess) => {
  if (windows) child.stdin?.end()
  else child.kill("SIGTERM")
}

const programs = {
  "Node's": [process.execPath, pathOf("../../server/dist/terminal-proxy.js")],
  "Blood's": [process.env["CODEVISOR_BLOOD_SERVER"] ?? "", "terminal-proxy"]
}

const heardBy = (child: ChildProcess) => {
  let text = ""
  child.stdout?.on("data", (bytes: Buffer) => (text += bytes.toString()))
  child.stderr?.on("data", (bytes: Buffer) => (text += bytes.toString()))
  const ended = new Promise<number | null>((done) => child.once("close", (code) => done(code)))
  onTestFinished(() => void child.kill("SIGKILL"))
  return { child, text: () => text, ended }
}

describe.each(Object.entries(programs))("%s terminal proxy", (_name, [program = "", ...first]) => {
  const open = async () => {
    const { services, spawner } = await makeServices("proxy-a")
    const server = await startWithApp(services)
    const folder = temporaryHome()
    tempDirs.push(folder)
    await jsonRequest(server, "/v1/projects", {
      method: "POST",
      body: JSON.stringify({ folderPath: folder, id: "proxied", name: "Proxied" })
    })
    const { body } = await jsonRequest(server, "/v1/sessions", {
      method: "POST",
      body: JSON.stringify({ projectId: "proxied", harnessId: "codex", title: "Shell" })
    })
    const flags = ["--server", `${server.url}/`, "--session-id", shaped<{ id: string }>(body).id]
    const words = [...first, ...flags, "--cwd", folder]
    const attach = (...more: ReadonlyArray<string>) => heardBy(spawn(program, [...words, ...more]))
    const shell = () =>
      vi.waitFor(() => {
        const [handler, started] = [spawner.handlers.at(-1), spawner.processes.at(-1)]
        if (handler === undefined || started === undefined) throw new Error("No shell yet")
        return { handler, started }
      }, SOON)
    return { attach, words, shell, spawner }
  }

  it("says what is missing", async () => {
    const { ended, text } = heardBy(spawn(program, [...first, "--session-id", "a"]))
    expect(await ended).toBe(1)
    expect(text()).toBe("Missing --server\n")
  })

  it("types into the shell, shows what it prints and ends with its code", async () => {
    const { attach, shell } = await open()
    const attached = attach("--shell", "/bin/zsh")
    const { handler, started } = await shell()
    attached.child.stdin?.write("echo hé\r")
    await vi.waitFor(() => expect(started.writes.join("")).toBe("echo hé\r"), SOON)

    handler.onOutput("hé\r\n")
    await vi.waitFor(() => expect(attached.text()).toBe("hé\r\n"), SOON)

    handler.onExit(7)
    attached.child.stdin?.end()
    expect(await attached.ended).toBe(7)
  })

  it("closes the shell when it is told to stop", async () => {
    const { attach, shell } = await open()
    const attached = attach(...stopFlags)
    const { handler, started } = await shell()
    handler.onOutput("ready")
    await vi.waitFor(() => expect(attached.text()).toBe("ready"), SOON)

    stop(attached.child)
    await vi.waitFor(() => expect(started.killCount).toBe(1), SOON)
  })

  it("can close the shell even if input ends while it connects", async () => {
    const { attach, shell } = await open()
    const attached = attach("--close-on-eof", "true")
    attached.child.stdin?.end()
    const { started } = await shell()
    await vi.waitFor(() => expect(started.killCount).toBe(1), SOON)
    expect(await attached.ended).toBe(0)
  })

  it("leaves the shell alone when it only attaches", async () => {
    const { attach, shell } = await open()
    const owner = attach()
    const { handler, started } = await shell()
    const second = attach("--attach-only", "true", ...stopFlags)
    handler.onOutput("ready")
    await vi.waitFor(() => expect(second.text()).toBe("ready"), SOON)

    stop(second.child)
    if (!windows) second.child.stdin?.end()
    await second.ended
    expect(started.killCount).toBe(0)
    expect(owner.child.exitCode).toBeNull()
  })

  it("follows the size of its window and passes every key on", async () => {
    const { words, shell, spawner } = await open()
    const window = pty.spawn(program, words, { cols: 100, rows: 30, cwd: "/" })
    onTestFinished(() => window.kill())
    let text = ""
    window.onData((data) => (text += data))
    const { handler, started } = await shell()
    expect(spawner.requests.at(-1)).toMatchObject({ cols: 100, rows: 30 })
    handler.onOutput("one\ntwo")
    await vi.waitFor(() => {
      const output = windows ? stripVTControlCharacters(text).replaceAll("\r\n", "\n") : text
      expect(output).toBe("one\ntwo")
    }, SOON)

    window.write("\u0003")
    await vi.waitFor(() => expect(started.writes).toEqual(["\u0003"]), SOON)

    window.resize(120, 40)
    await vi.waitFor(() => expect(started.resizes.at(-1)).toEqual([120, 40]), SOON)
  })
})
