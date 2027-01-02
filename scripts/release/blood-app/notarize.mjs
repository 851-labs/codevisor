import { execFileSync, spawnSync } from "node:child_process"
import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { fileURLToPath } from "node:url"

const KEY_NAMES = [
  "APP_STORE_CONNECT_API_KEY_BASE64",
  "APP_STORE_CONNECT_API_KEY_ID",
  "APP_STORE_CONNECT_ISSUER_ID"
]
const TRIES = 5

export function notarize(app, { env = process.env, pause = 30_000 } = {}) {
  const missing = KEY_NAMES.filter((name) => !env[name])
  if (missing.length > 0) throw new Error(`Missing: ${missing.join(", ")}`)
  const [key, keyId, issuer] = KEY_NAMES.map((name) => env[name])
  const work = mkdtempSync(join(tmpdir(), "codevisor-notarize."))
  try {
    const keyFile = join(work, `AuthKey_${keyId}.p8`)
    writeFileSync(keyFile, Buffer.from(key, "base64"), { mode: 0o600 })
    const signIn = ["--key", keyFile, "--key-id", keyId, "--issuer", issuer]
    const zip = join(work, "Codevisor.zip")
    execFileSync("ditto", ["-c", "-k", "--keepParent", app, zip])
    submit(zip, signIn)
  } finally {
    rmSync(work, { recursive: true, force: true })
  }
  staple(app, pause)
}

function submit(zip, signIn) {
  const options = ["--wait", "--timeout", "30m", "--output-format", "json"]
  const sent = notarytool(["submit", zip, ...signIn, ...options])
  const { id, status } = answerIn(sent.stdout)
  const log = id === undefined ? "" : notarytool(["log", id, ...signIn]).stdout
  console.log(log)
  if (status === "Accepted") return
  throw new Error(
    `Apple answered '${status ?? "nothing"}' (submission ${id ?? "none"})\n${sent.stdout}${sent.stderr}`
  )
}

function notarytool(words) {
  const { stdout, stderr } = spawnSync("xcrun", ["notarytool", ...words], { encoding: "utf8" })
  return { stdout: stdout ?? "", stderr: stderr ?? "" }
}

function answerIn(text) {
  try {
    return JSON.parse(text)
  } catch {
    return {}
  }
}

function staple(app, pause) {
  for (let attempt = 1; attempt <= TRIES; attempt++) {
    const { status } = spawnSync("xcrun", ["stapler", "staple", app], { stdio: "inherit" })
    if (status === 0) return
    if (attempt < TRIES) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, pause)
  }
  throw new Error("Apple's ticket couldn't be stapled to the app")
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [app] = process.argv.slice(2)
  if (app === undefined) throw new Error("usage: notarize.mjs <Codevisor.app>")
  notarize(resolve(app))
  console.log(`${app} is notarized and stapled`)
}
