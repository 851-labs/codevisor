import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { randomUUID } from "node:crypto"
import { once } from "node:events"
import { realpathSync } from "node:fs"
import { join, resolve } from "node:path"
import { DatabaseSync } from "node:sqlite"
import { setTimeout as delay } from "node:timers/promises"

import { buildReplay, withReplay } from "./replay.mjs"
import {
  agentProfile,
  checkVariant,
  codexProfile,
  initAgents,
  initCodex
} from "./server-profile.mjs"

const [kit, address, mode, count = "8", offset = "0", agent = "codex"] = process.argv.slice(2)
const root = resolve(import.meta.dirname, "../../..")
const sessions = 4
if (kit === "--init" || kit === "--init-agents") {
  console.log(kit === "--init" ? initCodex() : initAgents())
  process.exit(0)
}

assert.equal(process.platform, "darwin")
assert(
  kit && ["regular", "kit", "shared"].includes(mode),
  "pass a Kit checkout, local dev URL and variant"
)
assert.match(address, /^http:\/\/127\.0\.0\.1:\d+$/)
assert.match(count, /^[1-9]\d*$/)
assert.match(offset, /^\d+$/)
const lsof = (...args) => execFileSync("lsof", args, { encoding: "utf8" }).trim()
const pid = lsof("-t", "-iTCP:" + new URL(address).port, "-sTCP:LISTEN")
assert.match(pid, /^\d+$/)
const profile = agent === "codex" ? codexProfile(root, lsof) : agentProfile(agent, pid, mode)
assert(
  lsof("-a", "-p", pid, "-d", "cwd", "-Fn")
    .split("\n")
    .includes("n" + realpathSync(profile.dir)),
  "expected the dev server to be running in the isolated data directory"
)
const { version, bundled } = profile
const defaultAccountSql =
  "select id from harness_accounts where harness_id=? and profile_kind='default' and removed_at is null"
const executable = buildReplay(kit)

const call = async (path, body, method = body === undefined ? "GET" : "POST") => {
  const response = await fetch(address + "/v1" + path, {
    method,
    headers: { "Content-Type": "application/json" },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    signal: AbortSignal.timeout(35000)
  })
  assert(response.ok, method + " " + path + " returned " + response.status)
  const text = await response.text()
  return text ? JSON.parse(text) : undefined
}

const verifyLaunch = () => {
  let parent = pid
  for (let depth = 0; depth < 10 && Number(parent) > 1; depth++) {
    const command = execFileSync("ps", ["-ww", "-p", parent, "-o", "command="], {
      encoding: "utf8"
    })
    if (command.includes(join(root, "scripts/dev-owner.mjs"))) {
      const setting = execFileSync("ps", ["-Eww", "-p", parent, "-o", "command="], {
        encoding: "utf8"
      }).match(/(?:^|\s)CODEVISOR_HARNESS_KIT=([^\s]*)/)?.[1]
      checkVariant(setting, agent, mode)
      return
    }
    parent = execFileSync("ps", ["-p", parent, "-o", "ppid="], { encoding: "utf8" }).trim()
  }
  assert.fail("expected a local instance started by the worktree dev launcher")
}

verifyLaunch()

const replayClaudeAccount = async () => {
  const path = "/harnesses/claude-code/accounts"
  const label = "Isolated replay"
  const accounts = await call(path)
  const existing = accounts.find((row) => row.label === label && row.profileKind === "managed")
  const replay = existing ?? (await call(path, { label }))
  assert.equal(replay.profileKind, "managed")
  await call("/harnesses/auth/refresh?harnessId=claude-code", {})
  return replay
}

const replayAccount = async () => {
  if (agent === "claude-code") return replayClaudeAccount()
  const database = new DatabaseSync(join(profile.dir, "codevisor-server.sqlite"), {
    readOnly: true
  })
  try {
    const account = database.prepare(defaultAccountSql).get(agent)
    assert(account, "the local dev server needs a default profile for " + agent)
    return account
  } finally {
    database.close()
  }
}

const account = await replayAccount()

const workers = (launch) => {
  const ps = execFileSync("ps", ["-axo", "pid=,ppid=,rss=,comm="], { encoding: "utf8" })
  const processes = ps
    .trim()
    .split("\n")
    .map((line) => line.trim().split(/\s+/))
  const runner = processes.find(
    (p) => p[1] === pid && p.slice(3).join(" ").includes("codevisor-runner")
  )
  assert(runner, "local runner not running")
  return processes.filter((p) => p[1] === runner[0] && launch.owns(p[0], p.slice(3).join(" ")))
}
const assertIsolated = (launch, chats) => {
  const current = workers(launch)
  assert.equal(
    current.length,
    mode === "shared" ? 1 : chats,
    "wrong number of isolated workers, no prompt sent"
  )
  launch.check?.(current)
}
const drained = async (launch) => {
  const deadline = performance.now() + 5000
  while (workers(launch).length) {
    assert(performance.now() < deadline, "expected no active workers")
    await delay(50)
  }
}

const now = () => performance.now()
const pad = (value) => String(value).padStart(4, "0")
const turn = async (chat, n, sync) => {
  const before = await call(chat.path + "/transcript")
  const ws = new WebSocket(
    address.replace("http:", "ws:") +
      "/v1" +
      chat.path +
      "/events/socket?since=" +
      before.eventCursor
  )
  try {
    await once(ws, "open", { signal: AbortSignal.timeout(10000) })
    let first
    let ended
    const starts = []
    const ends = []
    const complete = Promise.withResolvers()
    let began
    ws.addEventListener("message", ({ data }) => {
      if (began === undefined) return
      const { payload } = JSON.parse(data)
      if (payload?.turnState === "started") starts.push(payload.turnId)
      if (payload?.sessionUpdate === "agent_message_patch" && payload.text?.length)
        first ??= now() - began
      if (payload?.turnState === "ended") {
        ends.push(payload.turnId)
        ended = now() - began
        complete.resolve(payload)
      }
    })
    if (sync) await sync()
    began = now()
    const receipt = await call(chat.path + "/prompt", {
      text: "replay:harness-bench-" + pad(chat.n),
      clientActionId: randomUUID()
    })
    assert(receipt.accepted)
    const finished = await Promise.race([complete.promise, delay(15000, undefined, { ref: false })])
    assert.ok(finished, "timeout waiting for terminal event")
    assert.equal(finished.stopReason, "end_turn")
    assert(!finished.stopKind, "unexpected failure: " + finished.stopKind)
    assert(first > 0 && ended >= first)
    const { items } = await call(chat.path + "/transcript")
    assert(finished.turnId)
    assert.deepEqual(starts, [finished.turnId])
    assert.deepEqual(ends, starts)
    assert.equal(items.length, before.items.length + 2)
    const response = items.at(-1)
    assert.equal(response.role, "assistant")
    assert.equal(response.isGenerating, false)
    assert.equal(response.stopReason, "end_turn")
    assert.equal(response.text, "harness-bench session=" + pad(chat.n) + " turn=" + pad(n))
    return { began, first, ended }
  } finally {
    ws.close()
  }
}

const batch = async (chats) => {
  const gate = Promise.withResolvers()
  let ready = 0
  const sync = async () => {
    if (++ready === chats.length) gate.resolve()
    await gate.promise
  }
  const turns = await Promise.all(chats.map((chat) => turn(chat, 3, sync)))
  return (
    Math.max(...turns.map((step) => step.began + step.ended)) -
    Math.min(...turns.map((step) => step.began))
  )
}

const measure = async (trial) => {
  const launch = profile.prepare(trial)
  try {
    return await runTrial(launch, trial)
  } finally {
    launch.close()
  }
}
const runTrial = async (launch, { cwd, metadata }) => {
  await drained(launch)
  const { id: projectId } = await call("/projects", { folderPath: cwd, name: agent + " replay" })
  const workspaceId = randomUUID()
  const chats = []
  const first = []
  const setup = []
  const follow = []
  try {
    for (let n = 1; n <= sessions; n++) {
      const start = now()
      const session = await call("/sessions", {
        projectId,
        workspaceId,
        harnessId: agent,
        harnessAccountId: account.id,
        title: "Replay " + n
      })
      const chat = { path: "/sessions/" + session.id, n }
      chats.push(chat)
      assert.equal(session.harnessAccountId, account.id)
      assert.equal(session.workspaceId, workspaceId)
      await call(chat.path + "/connect", {})
      const connect = now() - start
      assertIsolated(launch, chats.length)
      setup.push(connect)
      first.push(connect + (await turn(chat, 1)).first)
    }
    for (const chat of chats) follow.push((await turn(chat, 2)).first)
    const batchMs = await batch(chats)
    const processes = workers(launch)
    assert.equal(processes.length, mode === "shared" ? 1 : sessions)
    const rssMiB = processes.reduce((sum, p) => sum + Number(p[2]) / 1024, 0)
    if (agent === "codex") {
      const deadline = now() + 3000
      while (metadata().titles < sessions) {
        assert(now() < deadline, "expected one title per chat")
        await delay(20)
      }
    }
    return {
      layer: "server",
      agent,
      version,
      node: process.version,
      sessions,
      workload: "text",
      harness: mode,
      setup,
      first: first[0],
      additional: first.slice(1),
      follow,
      batchMs,
      workers: processes.length,
      rssMiB
    }
  } finally {
    if (chats.length) await call("/workspaces/" + workspaceId + "/archive", {})
    await drained(launch)
    for (const chat of chats) await call(chat.path, undefined, "DELETE")
    await call("/projects/" + projectId, undefined, "DELETE")
  }
}

for (let index = 0; index <= Number(count); index++) {
  const row = await withReplay(executable, sessions, 3, measure, agent, "text", bundled)
  if (agent === "codex") assert.equal(row.titles, sessions)
  if (index > 0) console.log(JSON.stringify({ ...row, pair: Number(offset) + index }))
  console.error(agent, mode, "round", index, "of", count)
}
