import assert from "node:assert/strict"
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { setTimeout as wait } from "node:timers/promises"

import { completedItem, done, models, startedItem } from "../../../../apps/server-conformance/runner/codex-scripts.mjs"
import { PACKAGED, ask, buildIn, closeApp, connected, health, healthyServer, home, installedFolder, openApp, programOf, startOf, tools, until, username } from "./try-person.mjs"

const WORK = "Work for a minute"
const QUEUED = "Then do this"
const note = join(home, "system-update.json")
const agentLog = join(home, "agent/log.jsonl")
const step = process.argv[2]
const steps = { work, changed, hold, held, later }
await steps[step]()
console.log(`try-system-update: ${username}: ${step} works`)

async function work() {
  writeAgent()
  const pid = await serverOfTheApp()
  const chat = await openChat()
  await ask(`/v1/sessions/${chat}/prompt`, { text: WORK })
  await until("the agent works", () => prompts().includes(WORK))
  await ask(`/v1/sessions/${chat}/prompt`, { text: QUEUED, delivery: "queue" })
  assert.equal((await queueOf(chat)).length, 1)
  remember({ pid, chat })
}

async function changed() {
  const { pid, chat } = remembered()
  await changedFrom(pid)
  await until("the agent hears the queued message", () => prompts().includes(QUEUED))
  const heard = prompts()
  assert.equal(heard[0], WORK)
  assert.ok(heard.length >= 3, `the agent didn't go on with its work before the queued message: ${heard.join(", ")}`)
  assert.equal(heard.at(-1), QUEUED)
  assert.equal(heard.filter((text) => text === QUEUED).length, 1)
  assert.deepEqual(await queueOf(chat), [])
}

async function hold() {
  const pid = await serverOfTheApp()
  const size = { cols: 80, rows: 24 }
  const { terminalId } = await ask("/v1/terminals", { sessionId: "trial", cwd: home, shell: "/bin/sh", args: ["-ic", "echo runs; sleep 600; true"], ...size })
  await until("the program runs", async () => (await screen(terminalId)).includes("runs"))
  remember({ pid, terminalId, folder: folderOfServer(pid) })
}

async function held() {
  const { pid, terminalId, folder } = remembered()
  const stillThere = async () => {
    assert.equal((await health())?.processId, pid, "the server was replaced while a program ran")
    assert.ok((await screen(terminalId)).includes("runs"))
  }
  await stillThere()
  assert.notEqual(buildIn(PACKAGED), buildIn(folder))
  for (const program of ["bin/codevisor-server", "bin/node", "libexec/codevisor-runner"]) assert.ok(existsSync(join(folder, program)), `${program} of the old version is gone`)
  const app = openApp()
  await connected(app)
  await wait(3000)
  await stillThere()
  await closeApp(app)
}

async function later() {
  const { pid } = remembered()
  await ask("/v1/terminals/session/trial", undefined, "DELETE")
  const app = openApp()
  await changedFrom(pid)
  await closeApp(app)
}

async function serverOfTheApp() {
  const app = openApp()
  const pid = await healthyServer()
  await connected(app)
  await closeApp(app)
  return pid
}

async function changedFrom(pid) {
  await until("the new version serves", async () => startOf().build === buildIn(PACKAGED) && (await health()) !== undefined)
  assert.notEqual(startOf().pid, pid)
  assert.equal(programOf(pid), "", "the old server still runs")
  assert.equal(folderOfServer(startOf().pid), installedFolder())
}

function folderOfServer(pid) {
  return programOf(pid).replace(/\/bin\/[^/]*$/, "")
}

async function openChat() {
  const accounts = "/v1/harnesses/codex/accounts"
  await until("the server finds the agent", async () => (await ask(accounts)).length > 0)
  const [account] = await ask(accounts)
  await ask(`${accounts}/${account.id}/auth/probe`, {})
  const folderPath = join(home, "project")
  mkdirSync(folderPath)
  const project = await ask("/v1/projects", { folderPath, name: "project" })
  return (await ask("/v1/sessions", { projectId: project.id, harnessId: "codex", title: "Trial" })).id
}

async function queueOf(chat) {
  const queue = await ask(`/v1/sessions/${chat}/queue`)
  return Array.isArray(queue) ? queue : queue.items
}

async function screen(terminal) {
  return JSON.stringify(await ask(`/v1/terminals/${terminal}/screen?format=text`))
}

function prompts() {
  if (!existsSync(agentLog)) return []
  const said = readFileSync(agentLog, "utf8").trim().split("\n").map((line) => JSON.parse(line))
  const turns = said.filter(({ method, params }) => method === "turn/start" && params.threadId !== "title-thread")
  return turns.map(({ params }) => params.input.find(({ type }) => type === "text")?.text)
}

function writeAgent() {
  const folder = join(home, "agent")
  const programs = join(home, ".local/bin")
  const message = { type: "agentMessage", id: "$turn-answer", phase: "final_answer" }
  const answer = [startedItem(message), completedItem({ ...message, text: "Done." }), done()]
  const account = { type: "chatgpt", email: "someone@example.com", planType: "plus" }
  const responses = {
    "account/read": { result: { account, requiresOpenaiAuth: true } },
    "turn/interrupt": { after: [done({ status: "interrupted" })] }
  }
  const script = { uniqueIds: true, models, title: [], responses, turns: { "": answer, [WORK]: [{ wait: 60_000 }, ...answer] } }
  for (const place of [folder, programs]) mkdirSync(place, { recursive: true })
  writeFileSync(join(folder, "script.json"), JSON.stringify(script))
  const fake = join(tools, "apps/server-conformance/runner/fake-codex.mjs")
  const program = join(programs, "codex")
  writeFileSync(program, `#!/bin/sh\nexport FAKE_AGENT_SCRIPT="${folder}/script.json" FAKE_AGENT_LOG="${agentLog}"\nexec "${process.execPath}" "${fake}" "$@"\n`)
  chmodSync(program, 0o755)
}

function remember(about) {
  writeFileSync(note, JSON.stringify(about))
}

function remembered() {
  return JSON.parse(readFileSync(note, "utf8"))
}
