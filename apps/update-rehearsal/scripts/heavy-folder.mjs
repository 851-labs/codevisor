import { execFileSync, spawn } from "node:child_process"
import { randomUUID } from "node:crypto"
import { mkdirSync, statSync, writeFileSync } from "node:fs"
import { createRequire } from "node:module"
import { join, resolve } from "node:path"
import { setTimeout as sleep } from "node:timers/promises"
import { pathToFileURL } from "node:url"

import { fillDatabase } from "./heavy-folder-rows.mjs"

const [server, home, gigabytes = "6.5", chats = "1700"] = process.argv.slice(2)
if (server === undefined || home === undefined) {
  console.error(
    "Use: node heavy-folder.mjs <unpacked released server> <new home folder> [GB] [chats]"
  )
  process.exit(1)
}

const size = { bytes: Number(gigabytes) * 1e9, chats: Number(chats) }
const root = resolve(server)
const folders = {
  home: resolve(home),
  data: join(resolve(home), ".codevisor/data"),
  projects: join(resolve(home), "projects")
}
const database = join(folders.data, "codevisor-server.sqlite")
const PORT = 48_917
const GIT = "/usr/bin/git"
const address = `http://127.0.0.1:${PORT}`
const share = (most) => Math.max(1, Math.round((most * size.chats) / 1700))

mkdirSync(folders.projects, { recursive: true })
say("Starting the released server on an empty folder")
await whileServing(async () => undefined)
const repositories = Array.from({ length: 12 }, (_, at) => makeRepository(`service-${at + 1}`))

say("Writing chats")
const projects = await fillDatabase({
  load,
  database,
  home: folders.home,
  repositories,
  size,
  share,
  say
})

say("Adding what only a running server makes")
await whileServing(addLiveThings)
say(`Done: ${(statSync(database).size / 1e9).toFixed(2)} GB in ${database}`)

async function addLiveThings() {
  const count = share(140)
  for (let at = 0; at < count; at += 1) {
    const project = projects[at % projects.length]
    const worktree = await ask("POST", `/v1/projects/${project.id}/worktrees`, {
      name: `feature-${at + 1}`
    })
    writeFileSync(join(worktree.path, "unsaved.txt"), `Not committed yet, ${at}\n`)
    const workspaceId = randomUUID()
    await ask("PUT", `/v1/workspaces/${workspaceId}`, {
      projectId: project.id,
      name: `Feature ${at + 1}`,
      hasCustomName: true,
      rootDirectory: worktree.path
    })
    if (at % 2 === 1) await ask("PATCH", `/v1/workspaces/${workspaceId}`, { isArchived: true })
  }
  for (let at = 0; at < share(120); at += 1) await upload(at)
  await ask("POST", "/v1/mcps", {
    name: "Notes",
    transport: "stdio",
    command: "true",
    authType: "none",
    enabled: false
  })
  await sleep(5_000)
}

async function upload(at) {
  const bytes = Buffer.alloc(200_000 + ((at * 7_919) % 2_000_000), `${at} picture `)
  const response = await fetch(`${address}/v1/files?name=picture-${at}.bin`, {
    method: "POST",
    headers: { "content-type": "application/octet-stream" },
    body: bytes
  })
  if (!response.ok)
    throw new Error(`Uploading answered ${response.status}: ${await response.text()}`)
}

async function ask(method, path, body) {
  const response = await fetch(`${address}${path}`, {
    method,
    headers: { "content-type": "application/json" },
    ...(body && { body: JSON.stringify(body) })
  })
  const text = await response.text()
  if (!response.ok) throw new Error(`${method} ${path} answered ${response.status}: ${text}`)
  return text === "" ? undefined : JSON.parse(text)
}

async function whileServing(work) {
  const child = spawn(
    join(root, "bin/codevisor-server"),
    ["serve", "--port", String(PORT), "--direct-path", "disabled"],
    { env: environment(), stdio: "inherit" }
  )
  const ended = new Promise((done) => child.once("exit", done))
  try {
    for (;;) {
      if (child.exitCode !== null) throw new Error("The released server didn't start")
      const answer = await fetch(`${address}/v1/health`).catch(() => undefined)
      if (answer?.ok && (await answer.json()).ok) break
      await sleep(200)
    }
    await work()
  } finally {
    child.kill("SIGTERM")
    await ended
  }
}

function environment() {
  return {
    HOME: folders.home,
    PATH: "/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin",
    LANG: "C.UTF-8",
    SHELL: "/bin/sh",
    CODEVISOR_SENTRY_DSN: "",
    CODEVISOR_POSTHOG_HOST: "",
    CODEVISOR_CLOUD_URL: "http://127.0.0.1:1"
  }
}

function makeRepository(name) {
  const folder = join(folders.projects, name)
  mkdirSync(join(folder, "src"), { recursive: true })
  const git = (...words) => execFileSync(GIT, ["-C", folder, ...words], { env: gitEnvironment() })
  git("init", "-q", "-b", "main")
  for (let at = 0; at < 300; at += 1) {
    writeFileSync(
      join(folder, "src", `file-${at}.ts`),
      `export const value${at} = ${at}\n`.repeat(40)
    )
  }
  git("add", "-A")
  git("commit", "-q", "-m", "Start")
  return folder
}

function gitEnvironment() {
  const person = { NAME: "Sample", EMAIL: "sample@example.com" }
  const names = ["AUTHOR", "COMMITTER"].flatMap((role) =>
    Object.entries(person).map(([part, value]) => [`GIT_${role}_${part}`, value])
  )
  return { ...environment(), ...Object.fromEntries(names) }
}

async function load(name) {
  const own = join(root, "node_modules/@codevisor/db/dist/index.js")
  if (name === "@codevisor/db") return import(pathToFileURL(own).href)
  return import(pathToFileURL(createRequire(own).resolve(name)).href)
}

function say(text) {
  console.log(`${new Date().toISOString().slice(11, 19)} ${text}`)
}
