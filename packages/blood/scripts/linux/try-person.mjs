import assert from "node:assert/strict"
import { execFileSync, spawn } from "node:child_process"
import { existsSync, readFileSync, readdirSync, readlinkSync, realpathSync } from "node:fs"
import { userInfo } from "node:os"
import { join } from "node:path"
import { setTimeout as wait } from "node:timers/promises"

export const UNIT = "codevisor-server.service"
export const PACKAGED = "/usr/lib/codevisor/app"
export const installedFolder = () => realpathSync(PACKAGED)
export const hasSystemd = existsSync("/run/systemd/system")
export const { uid, username, homedir: home } = userInfo()
export const data = join(home, ".codevisor/data")
export const tools = join(import.meta.dirname, "../../../..")
export const FEED_PORT = 45871

const settings = {
  HTTPS_PROXY: `http://127.0.0.1:${FEED_PORT}`,
  CURL_CA_BUNDLE: join(tools, "feed-certificate.pem"),
  CODEVISOR_ENABLE_ANALYTICS: "0",
  CODEVISOR_ENABLE_DIAGNOSTICS: "0"
}
const runtime = { XDG_RUNTIME_DIR: hasSystemd ? `/run/user/${uid}` : home }
if (hasSystemd) systemctl("set-environment", ...Object.entries({ ...settings, ...runtime }).map(([name, value]) => `${name}=${value}`))

export function environment() {
  return { ...settings, ...runtime, PATH: "/usr/bin:/bin:/usr/sbin:/sbin", HOME: home, USER: username, DISPLAY: process.env.DISPLAY, UI_GPU: "software" }
}

export function start(program, words) {
  return spawn(program, words, { cwd: home, env: environment(), stdio: "ignore", detached: true })
}

export function openApp() {
  return start("/usr/bin/codevisor-app", [])
}

export async function closeApp(app) {
  const ended = new Promise((resolve) => app.once("exit", resolve))
  app.kill("SIGTERM")
  await ended
}

export function systemctl(...words) {
  try {
    return execFileSync("systemctl", ["--user", ...words], { env: environment(), encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim()
  } catch (error) {
    return String(error.stdout).trim()
  }
}

export function codevisor(...words) {
  return execFileSync("/usr/bin/codevisor", words, { cwd: home, env: environment(), encoding: "utf8" }).trim()
}

function port() {
  const file = join(data, "server-port.json")
  return existsSync(file) ? JSON.parse(readFileSync(file, "utf8")).port : undefined
}

export async function health() {
  if (port() === undefined) return undefined
  try {
    const answer = await fetch(`http://127.0.0.1:${port()}/v1/health`, { signal: AbortSignal.timeout(2000) })
    const body = await answer.json()
    return body.ok ? { ...body, processId: startOf().pid } : undefined
  } catch {
    return undefined
  }
}

export async function ask(path, body, method = body === undefined ? "GET" : "POST") {
  const headers = { "content-type": "application/json" }
  const sent = { method, ...(body === undefined ? {} : { body: JSON.stringify(body) }) }
  const answer = await fetch(`http://127.0.0.1:${port()}${path}`, { headers, ...sent })
  const said = await answer.text()
  assert.ok(answer.ok, `${path} answered ${answer.status}: ${said}`)
  return said === "" ? undefined : JSON.parse(said)
}

export function startOf() {
  return JSON.parse(readFileSync(join(data, "server-startup.json"), "utf8"))
}

export async function healthyServer() {
  await until("the server works", async () => (await health()) !== undefined && startOf().state === "ready")
  return startOf().pid
}

export async function connected(app) {
  await until("the app is connected to its server", async () => {
    assert.equal(app.exitCode, null, `the app ended with ${app.exitCode}`)
    return port() !== undefined && connectionsOf(app.pid).includes(port())
  })
}

function connectionsOf(pid) {
  const sockets = new Set(readdirSync(`/proc/${pid}/fd`).map((name) => linkOf(`/proc/${pid}/fd/${name}`)))
  const lines = readFileSync("/proc/net/tcp", "utf8").trim().split("\n").slice(1).map((line) => line.trim().split(/\s+/))
  const open = lines.filter((line) => line[3] === "01" && sockets.has(`socket:[${line[9]}]`))
  return open.map((line) => Number.parseInt(line[2].split(":")[1], 16))
}

export function buildIn(folder) {
  return JSON.parse(readFileSync(join(folder, "BUILD.json"), "utf8")).buildNumber
}

export function processesOf(program) {
  const pids = readdirSync("/proc").filter((name) => /^\d+$/.test(name))
  return pids.map(Number).filter((pid) => programOf(pid).endsWith(`/bin/${program}`))
}

export function programOf(pid) {
  return linkOf(`/proc/${pid}/exe`)
}

function linkOf(path) {
  try {
    return readlinkSync(path)
  } catch {
    return ""
  }
}

export async function until(what, holds) {
  for (const end = Date.now() + 60000; Date.now() < end; await wait(100)) if (await holds()) return
  throw new Error(`Waited too long until ${what}`)
}
