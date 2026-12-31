import { existsSync, readdirSync, readFileSync, statSync } from "node:fs"
import { join } from "node:path"
import { setTimeout as pause } from "node:timers/promises"

import { packageFamilies } from "@codevisor/server/src/desktop/package-managers.js"
import { jsonRequest } from "@codevisor/server/src/test-support.js"
import { Effect } from "effect"
import { describe, expect, it, onTestFinished, vi } from "vitest"
import { WebSocket } from "ws"

import { account, linuxMachine, PATIENCE, startOnLinux } from "./linux-machine.js"
import { type Json, shaped } from "./reading.js"
import { setForTest } from "./stand-in-server.js"

const LONGER_THAN_THE_CHECKS_MS = 2500
const APT = packageFamilies.find(({ manager }) => manager === "apt")!

const runCommand = async (
  server: Parameters<typeof jsonRequest>[0],
  command: string
): Promise<string> => {
  const { body } = await jsonRequest(server, "/v1/exec", {
    method: "POST",
    body: JSON.stringify({ command, cwd: "/tmp" })
  })
  return JSON.stringify(body)
}

describe("setting up a Linux desktop", () => {
  it("installs what is missing, starts the desktop for agents, and removes it", async () => {
    setForTest("STAND_IN_SUDO", "passwordless")
    setForTest("STAND_IN_SUDO_MS", "400")
    const machine = linuxMachine()
    const { ask, status, shows, server, data } = await startOnLinux(machine, [
      "Xvnc",
      "dbus-run-session"
    ])

    const before = await status()
    const tooEarly = await ask("POST", "/start")
    const installing = await ask("POST", "/packages")
    const meanwhile = await ask("POST", "/start")
    const equipped = await shows(({ busy }) => busy === undefined)
    const started = await ask("POST", "/start")
    const info = await jsonRequest(server, "/v1/info")
    const surroundings = await runCommand(server, "env")
    const socket = join(machine.runtime, "codevisor-desktop.sock")
    const xauthority = statSync(join(machine.runtime, "codevisor-desktop.xauth"))
    const removed = await ask("DELETE")

    expect(before).toMatchObject({
      state: "none",
      missing: ["Xvnc", "dbus-run-session"],
      sudo: "passwordless",
      packageManager: "apt",
      account,
      system: "Debian GNU/Linux 13 (trixie)"
    })
    expect(tooEarly).toMatchObject({
      status: 409,
      body: { error: "The desktop can't start until these are installed: Xvnc, dbus-run-session" }
    })
    expect(installing).toMatchObject({ status: 200, body: { busy: "Installing packages" } })
    expect(meanwhile).toMatchObject({
      status: 409,
      body: { error: "Installing packages is still going on. Try again when it is done." }
    })
    expect(equipped).toMatchObject({ missing: [] })
    expect(equipped.failure).toBeUndefined()
    expect(machine.logged("sudo")).toEqual(APT.commands)
    expect(started).toMatchObject({
      status: 200,
      body: {
        state: "running",
        display: 1,
        keepsRunning: true,
        unmanaged: false,
        startsAtBoot: false
      }
    })
    expect(shaped<Json>(info.body).features).toEqual(
      expect.arrayContaining(["desktop-setup-v1", "screen-sharing-v1", "computer-use-stream-v1"])
    )
    expect(surroundings.split("\\n").filter((line) => /DISPLAY=/.test(line))).toEqual(
      expect.arrayContaining(["DISPLAY=:1", "CODEVISOR_DESKTOP_DISPLAY=:1"])
    )
    expect(xauthority.mode & 0o777).toBe(0o600)
    expect(machine.logged("Xvnc")[0]).toEqual([
      ":1",
      "-auth",
      join(machine.runtime, "codevisor-desktop.xauth"),
      "-rfbunixpath",
      socket,
      "-rfbunixmode",
      "0600",
      "-rfbport",
      "-1",
      "-localhost",
      "-nolisten",
      "tcp",
      "-geometry",
      "1440x900",
      "-depth",
      "24",
      "-SecurityTypes",
      "None"
    ])
    expect(machine.logged("session")[0]).toMatchObject({
      DISPLAY: ":1",
      XDG_SESSION_TYPE: "x11",
      XDG_RUNTIME_DIR: machine.runtime,
      XDG_CONFIG_DIRS: `${machine.runtime}/codevisor-desktop-xdg:/etc/xdg`
    })
    expect(removed).toMatchObject({ status: 200, body: { state: "none" } })
    await vi.waitFor(() => expect(readdirSync(machine.runtime)).toEqual([]), PATIENCE)
    expect(existsSync(join(data, "screen-sharing.json"))).toBe(false)
  })

  it("keeps the desktop in the account's systemd when there is one", async () => {
    setForTest("STAND_IN_SYSTEMD", "1")
    const machine = linuxMachine()
    const { ask, home, data } = await startOnLinux(machine)

    const started = await ask("POST", "/start")
    const unit = readFileSync(join(home, ".config/systemd/user/codevisor-desktop.service"), "utf8")
    const removed = await ask("DELETE")

    expect(started).toMatchObject({
      status: 200,
      body: {
        state: "running",
        keepsRunning: true,
        startAtBootHint: `sudo loginctl enable-linger ${account}`
      }
    })
    expect(unit).toContain(`"cli" "desktop" "run" "--data-dir" "${data}"\nRestart=on-failure`)
    expect(removed.body).toMatchObject({ state: "none" })
    expect(existsSync(join(home, ".config/systemd/user/codevisor-desktop.service"))).toBe(false)
  })

  it("says why an install failed and what needs an administrator", async () => {
    setForTest("STAND_IN_INSTALL", "fails")
    const machine = linuxMachine()
    const { ask, shows } = await startOnLinux(machine, ["Xvnc"])

    const refused = await ask("POST", "/packages")
    setForTest("STAND_IN_SUDO", "password")
    const fromAPage = await ask("GET", "", { origin: "https://example.com" })

    expect(refused).toMatchObject({
      status: 403,
      body: { error: "Installing packages needs an administrator on this machine" }
    })
    expect(await shows(({ busy }) => busy === undefined)).toMatchObject({ sudo: "password" })
    expect(fromAPage).toMatchObject({ status: 403 })
  })

  it("brings the desktop back when the server starts again", async () => {
    const machine = linuxMachine()
    const socket = join(machine.runtime, "codevisor-desktop.sock")
    const { ask, server, data } = await startOnLinux(machine)
    await ask("POST", "/start")
    const config = readFileSync(join(data, "screen-sharing.json"), "utf8")
    await ask("DELETE")
    await Effect.runPromise(server.close)

    const next = await startOnLinux(machine, [], [], ["apt-get"], config)
    const back = await next.shows(({ state }) => state === "running")
    await next.ask("DELETE")

    expect(back).toMatchObject({ display: 1, keepsRunning: true })
    expect(machine.logged("Xvnc").map((words) => words[4])).toEqual([socket, socket])
  })

  it("refuses a desktop that listens on the network", async () => {
    setForTest("STAND_IN_TCP", "1")
    const machine = linuxMachine()
    const { ask } = await startOnLinux(machine)

    const started = await ask("POST", "/start")

    expect(started.status).toBe(500)
    expect(shaped<Json>(started.body).error).toContain(
      "Xvnc listens on TCP port 5900, and the desktop must only listen on its socket"
    )
  })
})

describe("sharing a Linux machine's real screen", () => {
  it("follows the account's login at the screen", async () => {
    const machine = linuxMachine()
    const { ask, shows, server, status } = await startOnLinux(machine)

    const nobody = await ask("POST", "/screen")
    machine.logIn()
    const shared = await shows(({ screen }) => screen.state === "running")
    const viewer = new WebSocket(
      `ws://127.0.0.1:${server.port}/v1/screen-sharing/vnc/socket?displayId=vnc:screen`
    )
    onTestFinished(() => viewer.terminate())
    await vi.waitFor(() => expect(machine.logged("notify-send")).toHaveLength(1), PATIENCE)
    await pause(LONGER_THAN_THE_CHECKS_MS)
    const later = await status()
    machine.logOut()
    const waiting = await shows(({ screen }) => screen.state === "waiting")
    const removed = await ask("DELETE", "/screen")

    expect(nobody.body).toMatchObject({
      state: "none",
      screen: { state: "waiting", missing: [], others: [] }
    })
    expect(shared.screen).toMatchObject({ session: "x11", display: ":0" })
    expect(later.screen).toMatchObject({ state: "running" })
    expect(machine.logged("X0tigervnc")).toHaveLength(1)
    expect(machine.logged("X0tigervnc")[0].words.slice(0, 2)).toEqual(["-display", ":0"])
    expect(machine.logged("notify-send")[0]).toMatchObject({
      display: ":0",
      words: ["-a", "Codevisor", "Codevisor", "Someone started viewing this screen."]
    })
    expect(waiting.screen.session).toBeUndefined()
    expect(removed.body).toMatchObject({ screen: { state: "none" } })
  })

  it("names whoever else is at the screen and refuses Wayland desktops it can't share", async () => {
    const machine = linuxMachine()
    const { ask } = await startOnLinux(machine)

    machine.logIn({ name: "ada" })
    const theirs = await ask("POST", "/screen")
    machine.logIn({
      type: "wayland",
      env: { WAYLAND_DISPLAY: "wayland-0", XDG_RUNTIME_DIR: machine.runtime }
    })
    const wayland = await ask("POST", "/screen")

    expect(theirs).toMatchObject({ status: 409 })
    expect(shaped<Json>(theirs.body).error).toContain(
      `ada is logged in at this machine's screen, and Codevisor runs as ${account} here`
    )
    expect(wayland).toMatchObject({ status: 409 })
    expect(shaped<Json>(wayland.body).error).toContain(
      "runs a Wayland desktop that Codevisor can't share yet"
    )
  })
})
