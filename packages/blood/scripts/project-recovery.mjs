import assert from "node:assert/strict"
import { execFileSync, spawn } from "node:child_process"
import { once } from "node:events"
import { existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { createInterface } from "node:readline"
import { setTimeout as sleep } from "node:timers/promises"
import { gitExecutable } from "../../worktrees/dist/index.js"
import { fakeAgentEnvironment } from "./fake-agent.mjs"

const scratch = mkdtempSync(join(tmpdir(), "project-recovery-"))
const env = { ...fakeAgentEnvironment(scratch), TMPDIR: scratch, MISO_BACKGROUND: "1", UI_GPU: "software" }
const data = join(scratch, "data")
const cache = join(scratch, "cache")
const folder = join(scratch, "orchard")
const name = "recovery"
const drive = (command, ...args) =>
  execFileSync("build/tools/drive", [command, "--name", name, ...args], { env, stdio: "pipe", encoding: "utf8", timeout: 10000 })
const checkpoint = join(cache, "project-preferences-v2.json")
const record = () => JSON.parse(readFileSync(checkpoint, "utf8"))

async function until(description, check) {
  for (let attempt = 0; attempt < 120; attempt++) {
    if (await check()) return
    await sleep(100)
  }
  throw new Error(description)
}

let server
let client
async function startServer() {
  server = spawn(process.execPath, [
    "apps/server/dist/main.js", "serve", "--host", "127.0.0.1",
    "--db", join(data, "codevisor-server.sqlite"), "--auth", "token", "--kind", "local", "--name", "Test"
  ], { env, stdio: ["ignore", "pipe", "inherit"] })
  let url
  createInterface({ input: server.stdout }).on("line", (line) => {
    const found = line.match(/^Codevisor server listening at (http:\/\/127\.0\.0\.1:\d+)/)
    if (found) url = found[1]
  })
  await until("Scratch server did not start", () => url)
  return url
}

async function startClient(heading = "New chat") {
  client = spawn("build/client", [
    "--headless", "--listen", name, "--server-data", data, "--cache", cache, "--client-data", join(data, "client")
  ], { env, stdio: "inherit" })
  await until("Client did not open", () => {
    try {
      const tree = drive("tree")
      if (tree.includes("Get Started")) drive("do", "press Get Started")
      return tree.includes(heading)
    } catch {
      return false
    }
  })
  if (heading === "New chat") drive("do", "key cmd+n")
}

async function terminate(child) {
  if (!child || child.exitCode !== null || child.signalCode !== null) return
  const exit = once(child, "exit")
  child.kill("SIGKILL")
  await exit
}

try {
  mkdirSync(join(scratch, "miso-drive"), { mode: 0o700 })
  mkdirSync(join(data, "client"))
  execFileSync(gitExecutable(), ["init", "-q", folder], { env })
  writeFileSync(join(folder, "fruit"), "apples")
  const git = (...args) => execFileSync(gitExecutable(), ["-C", folder, ...args], { env })
  git("add", "fruit")
  git("-c", "user.name=Sample", "-c", "user.email=sample@example.invalid", "commit", "-qm", "Add fruit")
  const first = await startServer()
  const response = await fetch(first + "/v1/projects", {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ folderPath: folder })
  })
  assert.ok(response.ok)
  const { id } = await response.json()
  await startClient()
  await until("Project menu missing", () => drive("tree").includes('pop up button "Project"'))
  drive("do", "key opt+2", "type orchard", "key enter")
  await until("Project missing", () => drive("tree").includes('"Run location"'))
  server.kill("SIGSTOP")
  drive("do", "key opt+3", "type new worktree", "key enter")
  await until("Pending preference was not written", () => {
    const state = record()
    return state.target?.project === id && state.copies.some((host) =>
      host.pending.some((edit) => edit.project === id && edit.change.defaultRunLocation === "newWorktree"))
  })
  await terminate(client)
  await terminate(server)
  const second = await startServer()
  const project = async () => (await (await fetch(second + "/v1/projects")).json()).find((p) => p.id === id)
  assert.notEqual((await project()).defaultRunLocation, "newWorktree")
  await startClient()
  await until("The pending edit was not replayed", async () => (await project()).defaultRunLocation === "newWorktree")
  await until("The completed edit stayed in the queue", () => record().copies.every((h) => !h.pending.length))
  await until("Run location was not restored", () => drive("tree").includes('"Run location" = "New worktree"'))
  console.log("The project and pending run location survived SIGKILL and synced on restart.")

  renameSync(checkpoint, checkpoint + ".previous")
  mkdirSync(checkpoint)
  drive("do", "key opt+3", "type project folder", "key enter")
  const retry = "Project preferences weren’t saved. Try Again"
  await until("No recovery action on disk error", () => drive("tree").includes(retry))
  assert.equal((await project()).defaultRunLocation, "newWorktree")
  rmSync(checkpoint, { recursive: true })
  drive("do", "press " + retry)
  await until("Retry did not sync the edit", async () => (await project()).defaultRunLocation === "projectDirectory")
  await until("Retry did not persist completion", () => record().copies.some((h) =>
    !h.pending.length && h.projects.some((p) => p.id === id && p.defaultRunLocation === "projectDirectory")))
  console.log("Disk failure blocked the remote edit until retry.")

  const checkout = `#!/bin/sh
touch "$TMPDIR/checkout-started"
i=0
while [ ! -f "$TMPDIR/checkout-release" ] && [ "$i" -lt 20 ]; do
  sleep 1
  i=$((i + 1))
done
`
  writeFileSync(join(folder, ".git", "hooks", "post-checkout"), checkout, { mode: 0o755 })
  drive("do", "key opt+3", "type new worktree", "key enter")
  await until("Model missing", () => drive("tree").includes("GPT A"))
  const text = "Find the ripe apples"
  drive("do", "press Message", "type " + text, "key enter")
  await until("First message missing on disk", () => record().first?.text === text && record().first.checkout)
  await until("Checkout did not begin", () => existsSync(join(scratch, "checkout-started")))
  const pending = record().first
  assert.ok(pending?.checkout)
  assert.ok(drive("tree").includes(text))
  const followUp = "Which are green?"
  drive("do", "press Show Setup Log", "press Message", "type " + followUp)
  await until("The second draft is missing", () => drive("tree").includes(followUp))
  await sleep(600)
  await terminate(client)
  await startClient(text)
  await until("Restored draft missing", () => drive("tree").includes(followUp))
  writeFileSync(join(scratch, "checkout-release"), "")
  await until("No answer after restart", () => /look at how|Search looks/.test(drive("tree")))
  assert.ok(drive("tree").includes(followUp))
  const sessions = await (await fetch(second + "/v1/sessions")).json()
  const trees = await (await fetch(second + "/v1/projects/" + id + "/worktrees")).json()
  assert.deepEqual(trees.map(t => t.id), [pending.checkout])
  assert.deepEqual(sessions.filter(s => s.projectId === id).map(s => s.id), [pending.body.id])
  await until("Delivery stayed pending", () => !record().first && !record().sending?.length)
  console.log("The first answer arrived after SIGKILL with one checkout and one chat.")
} finally {
  await terminate(client)
  await terminate(server)
  rmSync(scratch, { recursive: true, force: true })
}
