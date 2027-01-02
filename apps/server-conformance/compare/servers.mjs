import { spawn } from "node:child_process"
import { closeSync, existsSync, openSync } from "node:fs"
import { join, resolve } from "node:path"
import { setTimeout as sleep } from "node:timers/promises"

const PORT = 48_921
const STARTS_WITHIN_MS = 600_000
const repo = resolve(import.meta.dirname, "../../..")

export const address = `http://127.0.0.1:${PORT}`

export const programs = {
  typescript: [process.execPath, join(repo, "apps/server/dist/main.js")],
  blood: [process.env.CODEVISOR_BLOOD_SERVER]
}

export const whileServing = async (name, home, logs, work) => {
  const [program, ...words] = programs[name]
  const log = openSync(join(logs, `${name}.log`), "a")
  const given = ["serve", "--port", String(PORT), "--direct-path", "disabled"]
  const server = spawn(program, [...words, ...given], {
    env: environmentIn(home),
    stdio: ["ignore", log, log]
  })
  const ended = new Promise((done) => server.once("exit", done))
  try {
    await answering(server, name)
    return await work()
  } finally {
    server.kill("SIGTERM")
    await ended
    closeSync(log)
  }
}

const answering = async (server, name) => {
  const giveUpAt = Date.now() + STARTS_WITHIN_MS
  while (Date.now() < giveUpAt) {
    if (server.exitCode !== null)
      throw new Error(`The ${name} server ended with ${server.exitCode}`)
    const answer = await fetch(`${address}/v1/health`).catch(() => undefined)
    if (answer?.ok && (await answer.json()).ok) return
    await sleep(100)
  }
  throw new Error(`The ${name} server didn't answer`)
}

const environmentIn = (home) => ({
  HOME: home,
  PATH: `${join(home, "bin")}:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin`,
  LANG: "C.UTF-8",
  SHELL: existsSync(join(home, "bin/shell")) ? join(home, "bin/shell") : "/bin/sh",
  TMPDIR: process.env.TMPDIR ?? "/tmp",
  CODEVISOR_BLOOD_RUNNER: process.env.CODEVISOR_BLOOD_RUNNER,
  CODEVISOR_PLUGINS_FOLDER: join(repo, "plugins"),
  CODEVISOR_SENTRY_DSN: "",
  CODEVISOR_POSTHOG_HOST: "",
  CODEVISOR_CLOUD_URL: "http://127.0.0.1:1"
})
