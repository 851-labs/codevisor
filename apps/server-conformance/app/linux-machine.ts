import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync
} from "node:fs"
import { userInfo } from "node:os"
import { join } from "node:path"

import { jsonRequest } from "@codevisor/server/src/test-support.js"
import { onTestFinished, vi } from "vitest"

import { type Json } from "./reading.js"
import { removeSoon } from "./removing.js"
import { clearForTest, setForTest, startWithStandIns } from "./stand-in-server.js"

export const PATIENCE = { timeout: 25_000, interval: 50 }
export const account = userInfo().username

const RELEASE = 'PRETTY_NAME="Debian GNU/Linux 13 (trixie)"\nNAME="Debian GNU/Linux"\nID=debian\n'
const DESKTOP = ["Xvnc", "startxfce4", "xfconf-query", "dbus-run-session", "xclip", "python3"]
const PLAIN = new Set(["startxfce4", "xfconf-query"])

export interface LinuxMachine {
  readonly root: string
  readonly runtime: string
  readonly logged: (name: string) => ReadonlyArray<Json>
  readonly logIn: (session?: Partial<GraphicalLogin>) => void
  readonly logOut: () => void
  readonly becomes: (release: string) => void
}

interface GraphicalLogin {
  readonly name: string
  readonly pid: number
  readonly type: string
  readonly env: Readonly<Record<string, string>>
}

export const linuxMachine = (): LinuxMachine => {
  const folder = realpathSync(mkdtempSync("/tmp/cvd-"))
  onTestFinished(() => removeSoon(folder))
  const root = join(folder, "root")
  const runtime = join(folder, "run")
  mkdirSync(runtime, { mode: 0o700 })
  for (const place of ["etc", "proc/net", "tmp/.X11-unix"])
    mkdirSync(join(root, place), { recursive: true })
  writeFileSync(join(root, "etc/os-release"), RELEASE)
  writeFileSync(join(root, "proc/mounts"), "/dev/sda1 / ext4 rw,relatime 0 0\n")
  for (const table of ["tcp", "unix"])
    writeFileSync(join(root, "proc/net", table), "  sl  local_address\n")
  writeFileSync(join(root, "logins.json"), "[]")
  return {
    root,
    runtime,
    becomes: (release) => writeFileSync(join(root, "etc/os-release"), release),
    logged: (name) => logged(join(root, `${name}.log`)),
    logIn: (session = {}) =>
      logIn(root, { name: account, pid: 4242, type: "x11", env: { DISPLAY: ":0" }, ...session }),
    logOut: () => {
      writeFileSync(join(root, "logins.json"), "[]")
      rmSync(join(root, "proc/4242"), { force: true, recursive: true })
    }
  }
}

export const startOnLinux = async (
  machine: LinuxMachine,
  missing: ReadonlyArray<string> = [],
  more: ReadonlyArray<string> = [],
  managers: ReadonlyArray<string> = ["apt-get"],
  config?: string
) => {
  setForTest("CODEVISOR_DESKTOP_ROOT", machine.root)
  setForTest("XDG_RUNTIME_DIR", machine.runtime)
  setForTest("BLOOD_SERVER_HAS_DESKTOPS", "1")
  clearForTest(["DISPLAY", "WAYLAND_DISPLAY", "XAUTHORITY", "XDG_CONFIG_DIRS"])
  const programs = [
    ...DESKTOP.filter((name) => !PLAIN.has(name)),
    "X0tigervnc",
    "notify-send",
    "loginctl",
    "systemctl",
    "sudo",
    ...more
  ]
  const addPrograms = (home: string) => {
    const folder = join(home, ".local/bin")
    mkdirSync(folder, { recursive: true })
    for (const name of [...PLAIN, ...managers])
      writeFileSync(join(folder, name), "#!/bin/sh\n", { mode: 0o755 })
  }
  const started = await startWithStandIns(programs, {}, {}, addPrograms, (data) => {
    if (config !== undefined) writeFileSync(join(data, "screen-sharing.json"), config)
  })
  const shelf = join(machine.root, "shelf")
  mkdirSync(shelf, { recursive: true })
  for (const name of missing) renameSync(join(started.home, ".local/bin", name), join(shelf, name))
  const ask = (method: string, path = "", headers: Readonly<Record<string, string>> = {}) =>
    jsonRequest(started.server, `/v1/desktop${path}`, { method, headers })
  const status = async (path = ""): Promise<Json> => (await ask("GET", path)).body
  const shows = (matches: (status: Json) => boolean, path = "") =>
    vi.waitFor(async () => {
      const seen = await status(path)
      if (!matches(seen)) throw new Error(`Not yet: ${JSON.stringify(seen)}`)
      return seen
    }, PATIENCE)
  return { ...started, ask, status, shows }
}

const logged = (path: string): ReadonlyArray<Json> =>
  existsSync(path)
    ? readFileSync(path, "utf8")
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line))
    : []

const logIn = (root: string, { name, pid, type, env }: GraphicalLogin): void => {
  const process = join(root, "proc", String(pid))
  mkdirSync(process, { recursive: true })
  const all = {
    XDG_SEAT: "seat0",
    DBUS_SESSION_BUS_ADDRESS: "unix:path=/run/user/1000/bus",
    ...env
  }
  writeFileSync(
    join(process, "status"),
    `Name:\txfce4-session\nUid:\t${userInfo().uid}\t${userInfo().uid}\n`
  )
  writeFileSync(
    join(process, "environ"),
    Object.entries(all)
      .map(([key, value]) => `${key}=${value}\0`)
      .join("")
  )
  writeFileSync(join(process, "comm"), "xfce4-session\n")
  writeFileSync(join(process, "cgroup"), "0::/user.slice/user-1000.slice/session-7.scope\n")
  writeFileSync(join(process, "stat"), `${pid} (xfce4-session) S 1 ${"0 ".repeat(17)}900 0\n`)
  if (env.DISPLAY !== undefined)
    writeFileSync(join(root, "tmp/.X11-unix", `X${env.DISPLAY.slice(1)}`), "")
  const login = {
    Id: "7",
    Name: name,
    Seat: "seat0",
    Class: "user",
    Remote: "no",
    State: "active",
    Type: type,
    Display: env.DISPLAY ?? ""
  }
  writeFileSync(join(root, "logins.json"), JSON.stringify([login]))
  chmodSync(process, 0o755)
}
