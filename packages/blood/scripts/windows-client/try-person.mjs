import assert from "node:assert/strict"
import { execFileSync, spawnSync } from "node:child_process"
import { existsSync, mkdirSync, readFileSync } from "node:fs"
import { join, resolve } from "node:path"
import { setTimeout as wait } from "node:timers/promises"

export const FEED_PORT = 45871
const SERVER_PORT = "45872"
const PATIENCE_MS = 60_000

export const [out, keys] = process.argv.slice(2).map((path) => resolve(path))
if (keys === undefined || !existsSync(join(out, "trial"))) throw new Error("Expected a package that was made with -Trial, and the folder of its keys")
export const nonce = readFileSync(join(out, "trial"), "utf8")
export const installed = Number(readFileSync(join(out, "windows-build"), "utf8"))
export const app = join(out, "Programs\\Codevisor")
export const starter = join(app, "Codevisor.exe")
export const shortcut = join(out, "Codevisor.lnk")
export const key = `HKCU:\\Software\\CodevisorTrial-${nonce}`

const home = join(out, "person")
const local = join(home, "AppData\\Local")
export const own = join(home, ".codevisor")
export const data = join(own, "data")
for (const folder of [join(local, "Temp"), join(home, "AppData\\Roaming"), join(home, "Desktop")]) mkdirSync(folder, { recursive: true })

const leftOut = new Set(["HOME", "HOMEDRIVE", "HOMEPATH", "CODEVISOR_DATA_DIR", "CODEVISOR_LOGS_DIR", "TMPDIR"])
export const environment = {
  ...Object.fromEntries(Object.entries(process.env).filter(([name]) => !leftOut.has(name.toUpperCase()))),
  USERPROFILE: home,
  LOCALAPPDATA: local,
  APPDATA: join(home, "AppData\\Roaming"),
  TEMP: join(local, "Temp"),
  TMP: join(local, "Temp"),
  CODEVISOR_DEV_INSTANCE_ID: "windows-trial",
  CODEVISOR_PORT: SERVER_PORT,
  CODEVISOR_CLOUD_URL: "http://127.0.0.1:1",
  CODEVISOR_ENABLE_ANALYTICS: "0",
  CODEVISOR_ENABLE_DIAGNOSTICS: "0",
  HTTPS_PROXY: `http://127.0.0.1:${FEED_PORT}`,
  CURL_CA_BUNDLE: join(keys, "feed-certificate.pem"),
  UI_GPU: process.env.UI_GPU ?? "software"
}

export function call(program, ...words) {
  return spawnSync(program, words, { env: environment, stdio: "ignore", windowsHide: true }).status
}

export function open(program) {
  powershell(`Start-Process -FilePath '${program}'`)
}

export function powershell(script) {
  const words = ["-NoProfile", "-NonInteractive", "-Command", `$ErrorActionPreference='Stop';${script};exit 0`]
  return execFileSync("powershell.exe", words, { env: environment, encoding: "utf8", windowsHide: true }).trim()
}

export function folderOf(build) {
  return join(app, `versions\\windows-${build}`)
}

export function running() {
  const script = `Get-Process Codevisor,codevisor-* -ErrorAction SilentlyContinue | Where-Object Path -like '${app}\\*' | ForEach-Object { "$($_.Id)|$($_.Path)|$($_.MainWindowTitle)" }`
  const lines = powershell(script).split(/\r?\n/).filter(Boolean)
  return lines.map((line) => {
    const [pid, path, title] = line.split("|")
    return { pid: Number(pid), path, title }
  })
}

export function appNow() {
  return running().filter(({ path }) => path.endsWith("\\bin\\Codevisor.exe"))
}

export function startOf() {
  const file = join(data, "server-startup.json")
  return existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : {}
}

function port() {
  const file = join(data, "server-port.json")
  return existsSync(file) ? JSON.parse(readFileSync(file, "utf8")).port : undefined
}

export async function health() {
  if (port() === undefined) return undefined
  try {
    const answer = await fetch(`http://127.0.0.1:${port()}/v1/health`, { signal: AbortSignal.timeout(2000) })
    return await answer.json()
  } catch {
    return undefined
  }
}

export async function ask(path, body) {
  const headers = { "content-type": "application/json" }
  const sent = body === undefined ? {} : { method: "POST", body: JSON.stringify(body) }
  const answer = await fetch(`http://127.0.0.1:${port()}${path}`, { headers, ...sent })
  const said = await answer.text()
  assert.ok(answer.ok, `${path} answered ${answer.status}: ${said}`)
  return JSON.parse(said)
}

export async function runs(build) {
  await until(`the server of ${build} works`, async () => startOf().state === "ready" && startOf().build === build && (await health())?.ok)
  await until(`the app of ${build} shows its window`, () => appNow().some(({ title }) => title !== ""))
  const all = running()
  assert.deepEqual(all.filter(({ path }) => path.endsWith("\\Codevisor.exe")).map(({ path }) => path), [join(folderOf(build), "bin\\Codevisor.exe")])
  assert.equal(all.find(({ pid }) => pid === startOf().pid)?.path, join(folderOf(build), "bin\\codevisor-server.exe"))
}

export async function until(what, holds) {
  for (const end = Date.now() + PATIENCE_MS; Date.now() < end; await wait(200)) if (await holds()) return
  throw new Error(`Waited too long until ${what}`)
}
