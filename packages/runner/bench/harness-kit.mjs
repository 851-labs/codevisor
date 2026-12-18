import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { mkdirSync, writeFileSync } from "node:fs"
import { basename, join } from "node:path"
import { setTimeout as delay } from "node:timers/promises"

import { makeOpenCodeProvider, makeOpenCodeServerPool } from "@codevisor/adapter-opencode"
import { locateExecutableOnPath, makeAgentRuntime } from "@codevisor/agent-runtime"
import { Effect } from "effect"

import { agentProviderFactories } from "../dist/providers.js"
import { checkActivity, expectedWorkers } from "./lifecycle.mjs"
import { buildReplay, withReplay } from "./replay.mjs"

const [
  kit,
  count = "30",
  harness = "codex",
  sizes = "1,4",
  workload = "text",
  baseline = "regular"
] = process.argv.slice(2)
assert(["regular", "wire", "shared-wire"].includes(baseline), "unsupported comparison")
if (baseline === "shared-wire") assert.equal(harness, "codex")
const repeats = Number(count)
const binary = {
  codex: "codex",
  "claude-code": "claude",
  gemini: "gemini",
  opencode: "opencode",
  antigravity: "agy",
  "opencode-acp": "opencode",
  "antigravity-acp": "agy"
}[harness]
assert(binary, "Provide a supported harness")
const cli = locateExecutableOnPath(binary, process.env)
assert(
  kit && Number.isSafeInteger(repeats) && repeats > 0 && repeats % 2 === 0,
  "Pass the path to lil-harness-kit and a positive even repeat count"
)
assert(cli, "Install " + binary + " on PATH")
assert(["text", "cancel", "mcp", "idle"].includes(workload), "Unsupported workload")
if (harness.endsWith("-acp")) {
  assert(
    process.env.CODEVISOR_HARNESS_KIT?.split(",").includes("acp-agents"),
    "Enable ACP aliases with CODEVISOR_HARNESS_KIT=acp-agents"
  )
}
const api = { opencode: "opencode-acp", antigravity: "antigravity-acp" }[harness] ?? harness
const replay = buildReplay(kit)
const version = execFileSync(cli, ["--version"], { encoding: "utf8" }).trim()
const run = Effect.runPromise
const now = () => performance.now()
const pad = (n) => String(n).padStart(4, "0")

const workerMemory = () => {
  const ps = execFileSync("ps", ["-ax", "-o", "pid=,ppid=,rss=,comm="], { encoding: "utf8" })
  const processes = ps
    .trim()
    .split("\n")
    .map((line) => {
      const [pid, parent, rss, ...name] = line.trim().split(/\s+/)
      return { pid, parent, rss: Number(rss), name: basename(name.join(" ")) }
    })
  const children = (pid) => processes.filter((p) => p.parent === pid)
  const treeRSS = (p) => children(p.pid).reduce((sum, c) => sum + treeRSS(c), p.rss)
  const names = new Set([basename(cli), "node", "antigravity"])
  const workers = children(String(process.pid)).filter((p) => names.has(p.name))
  return { workers: workers.length, rssMiB: workers.reduce((sum, p) => sum + treeRSS(p), 0) / 1024 }
}

const drained = async () => {
  const deadline = now() + 5000
  while (workerMemory().workers > 0) {
    assert(now() < deadline, "Worker did not exit after close")
    await delay(20)
  }
}

const runtimeFor = ({ env, home, setting, variant, activity }) => {
  const factories = agentProviderFactories(home, setting)
  const legacyPool =
    harness === "opencode" && variant === "regular" ? makeOpenCodeServerPool() : undefined
  const transportOnly = variant === "wire" || variant === "shared-wire"
  const providerFactories = factories.map((factory) => (environment) => {
    const provider = factory(environment)
    if (legacyPool && provider.id === "opencode")
      return makeOpenCodeProvider(environment, { server: { pool: legacyPool } })
    if (transportOnly) delete provider.managedSessions
    const managed = provider.managedSessions
    if (workload === "idle" && managed) {
      return {
        ...provider,
        managedSessions: {
          ...managed,
          policy: { ...managed.policy, maxIdleSessions: 1, idleTimeoutMs: null }
        }
      }
    }
    return provider
  })
  const runtime = makeAgentRuntime({
    env:
      harness === "antigravity" ? { ...env, CODEVISOR_AGY_GEMINI_DIR: env.HOME + "/.gemini" } : env,
    locateExecutable: (name) => (name === binary ? cli : undefined),
    providerFactories,
    onSessionActivity: (event, key) => {
      if (key.agent !== harness) activity.mismatch = true
      activity[event] = (activity[event] ?? 0) + 1
    }
  })
  return {
    ...runtime,
    closeAllSessions: async () => {
      await runtime.closeAllSessions()
      await legacyPool?.close()
    }
  }
}

const observer = () => {
  let firstText
  let ended
  let started
  let terminals = 0
  let starts = []
  let text = ""
  const sink = (event) => {
    if (event.payload?.turnState === "started") starts.push(event.payload.turnId)
    if (event.payload?.turnState === "ended") {
      terminals++
      ended = event.payload
    }
    if (event.payload?.sessionUpdate !== "agent_message_chunk") return
    const delta = event.payload.content.text
    if (!delta) return
    firstText ??= now()
    started?.resolve()
    text += delta
  }
  const prompt = async (runtime, id, n, turn, held) => {
    started = held
    text = ""
    firstText = undefined
    ended = undefined
    terminals = 0
    starts = []
    const sent = now()
    const result = await run(
      runtime.prompt(id, "replay:harness-bench-" + pad(n)).pipe(Effect.timeout(30000))
    )
    const duration = now() - sent
    assert.equal(
      result.stopReason,
      held ? "cancelled" : "end_turn",
      JSON.stringify(result).slice(0, 340)
    )
    assert.equal(terminals, 1, "expected exactly one terminal event")
    assert(ended.turnId, "missing turn ID")
    assert.deepEqual(
      starts,
      [ended.turnId],
      "expected the original prompt to own the terminal event"
    )
    assert.equal(ended.stopReason, result.stopReason, "terminal event disagrees with prompt")
    assert(!ended.stopKind, JSON.stringify(ended).slice(0, 280))
    assert(Number.isFinite(firstText), "no first text")
    const expected = "harness-bench session=" + pad(n) + " turn=" + pad(turn)
    if (held) assert(expected.startsWith(text))
    else assert.equal(text, harness === "antigravity" ? expected + "\n" : expected)
    return { first: firstText - sent, duration }
  }
  return { sink, prompt }
}

const start = async (runtime, { cwd, gateways }, n, previous) => {
  const options =
    harness === "antigravity"
      ? { configSelections: { model: "gemini-3.1-pro", thought_level: "high" } }
      : undefined
  const gateway = gateways?.[n - 1]
  const reader = observer()
  const startAt = now()
  const id =
    previous ??
    (await run(runtime.createAgentSession(harness, cwd, reader.sink, undefined, gateway, options)))
  if (previous)
    await run(runtime.loadAgentSession(harness, id, cwd, reader.sink, undefined, gateway, options))
  if (gateway && harness === "codex") await run(runtime.setConfigOption(id, "model", "gpt-5.5"))
  const setup = now() - startAt
  const prompt = (turn, held) => reader.prompt(runtime, id, n, turn, held)
  const initial = await prompt(previous ? 5 : 1)
  return { id, prompt, setup, first: initial.first + setup }
}

const closing = async (runtime) => {
  for (const id of runtime.loadedAgentSessionIds()) await run(runtime.closeAgentSession(id))
  await runtime.closeAllSessions()
  await drained()
}

const interrupt = async (runtime, [target, peer]) => {
  const held = Promise.withResolvers()
  const pending = target.prompt(2, held)
  const finishedEarly = pending.then(() => assert.fail("held reply completed before cancellation"))
  await Promise.race([held.promise, finishedEarly])
  const other = await Promise.race([peer.prompt(2), finishedEarly])
  const memory = workerMemory()
  const began = now()
  const outcome = await run(runtime.cancel(target.id).pipe(Effect.timeout(15000)))
  await pending
  return { peerFirst: other.first, cancelMs: now() - began, state: outcome.runtimeState, ...memory }
}

const sequence = async (open) => {
  const follow = []
  for (const turn of [2, 3]) {
    for (const chat of open) follow.push(await chat.prompt(turn))
  }
  const batchStart = now()
  const batch = await Promise.all(open.map((chat) => chat.prompt(4)))
  const batchMs = now() - batchStart
  const memory = workerMemory()
  assert(memory.workers > 0 && memory.rssMiB > 0, "Could not find CLI children")
  return {
    setup: open[0].setup,
    first: open[0].first,
    additional: open.slice(1).map((chat) => chat.first),
    follow: follow.map((turn) => turn.first),
    turn: follow.map((turn) => turn.duration),
    batchMs,
    batchFirst: batch.map((turn) => turn.first),
    ...memory
  }
}

const afterIdle = async (open, variant) => {
  const newest = open.at(-1)
  const expected = expectedWorkers({
    harness: variant,
    sessions: open.length,
    agent: harness,
    workload
  })
  const deadline = now() + 5000
  while (workerMemory().workers > expected) {
    assert(now() < deadline, "idle workers did not retire")
    await delay(20)
  }
  const memory = workerMemory()
  const warm = await newest.prompt(2)
  const wake = []
  for (const chat of open.slice(0, -1)) wake.push((await chat.prompt(2)).first)
  return { warm: warm.first, wake, ...memory }
}

const measure = async (config, sessions) => {
  if (harness === "antigravity") {
    const settings = join(config.home, ".gemini", "antigravity-cli")
    mkdirSync(settings, { recursive: true })
    writeFileSync(join(settings, "settings.json"), JSON.stringify({ modelProvider: "gemini" }), {
      flag: "wx"
    })
  }
  const open = []
  const runtime = runtimeFor(config)
  let stats
  try {
    for (let n = 1; n <= sessions; n++) open.push(await start(runtime, config, n))
    if (workload === "cancel") return await interrupt(runtime, open)
    if (workload === "idle") return await afterIdle(open, config.variant)
    stats = await sequence(open)
  } finally {
    await closing(runtime)
  }
  const restored = runtimeFor(config)
  try {
    const resumes = []
    for (const [i, chat] of open.entries()) {
      const loaded = await start(restored, config, i + 1, chat.id)
      resumes.push(loaded.first)
    }
    return { ...stats, resume: resumes[0], additionalResume: resumes.slice(1) }
  } finally {
    await closing(restored)
  }
}

const median = (values) => {
  if (!values.length) return "—"
  const sorted = values.toSorted((a, b) => a - b)
  const k = Math.floor(values.length / 2)
  if (values.length % 2 === 1) return sorted[k].toFixed(2)
  return ((sorted[k] + sorted[k - 1]) / 2).toFixed(2)
}

const summarize = (rows, variants) => {
  let fields = ["first", "additional", "follow", "batchMs", "resume", "workers", "rssMiB"]
  if (workload === "cancel") fields = ["peerFirst", "cancelMs", "workers", "rssMiB"]
  if (workload === "idle") fields = ["warm", "wake", "workers", "rssMiB"]
  console.error(["Median", ...fields].join("\t"))
  for (const variant of variants) {
    const trials = rows.filter((row) => row.harness === variant)
    const metrics = fields.map((field) => median(trials.flatMap((row) => row[field])))
    console.error([variant, ...metrics].join("\t"))
  }
}

const trial = async (variant, sessions, pair) => {
  const activity = {}
  const setting = {
    regular: "0",
    kit: "1",
    wire: "1",
    shared: "codex-shared",
    "shared-wire": "codex-shared"
  }[variant]
  const result = await withReplay(
    replay,
    sessions,
    workload === "cancel" || workload === "idle" ? 2 : 5,
    (config) => measure({ ...config, setting, variant, activity }, sessions),
    api,
    workload === "idle" ? "text" : workload
  )
  if (harness === "codex") assert.equal(result.titles, sessions)
  assert.equal(
    result.workers,
    expectedWorkers({ harness: variant, agent: harness, workload, sessions })
  )
  const row = {
    baseline,
    activity,
    sessions,
    pair,
    workload,
    agent: harness,
    harness: variant,
    version,
    node: process.version,
    ...result
  }
  checkActivity(row)
  return row
}

const orderFor = (variants, pair) => {
  const rotation = Math.floor(Math.max(pair - 1, 0) / 2)
  const index = variants.length === 2 ? 0 : rotation % variants.length
  const order = [...variants.slice(index), ...variants.slice(0, index)]
  if (pair % 2 === 0) order.reverse()
  return order
}

const compare = async (sessions, variants) => {
  const rows = []
  let model
  for (let pair = 0; pair <= repeats; pair++) {
    for (const variant of orderFor(variants, pair)) {
      const row = await trial(variant, sessions, pair)
      assert(row.model, "missing model")
      model ??= row.model
      assert.equal(row.model, model, "different chat models")
      if (pair === 0) continue
      rows.push(row)
      console.log(JSON.stringify(row))
    }
    console.error(sessions, "chats, round", pair, "of", repeats)
  }
  summarize(rows, variants)
}

console.error("Benchmarking", version, process.version)
for (const size of sizes.split(",").map(Number)) {
  if (workload === "cancel") assert.equal(size, 2)
  else if (workload === "idle") assert.equal(size, 4)
  else assert([1, 4].includes(size))
  const variants = [baseline, baseline === "shared-wire" ? "shared" : "kit"]
  if (baseline === "regular" && harness === "codex") variants.push("shared")
  await compare(size, variants)
}
