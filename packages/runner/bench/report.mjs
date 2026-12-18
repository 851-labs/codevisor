import assert from "node:assert/strict"
import { readFileSync } from "node:fs"

import { checkActivity, expectedWorkers } from "./lifecycle.mjs"

const sorted = (numbers) => numbers.toSorted((a, b) => a - b)
const median = (numbers) => {
  const values = sorted(numbers)
  const mid = Math.floor(values.length / 2)
  if (values.length % 2) return values[mid]
  return (values[mid - 1] + values[mid]) / 2
}
const percentile = (values, p) => sorted(values)[Math.ceil(values.length * p) - 1]
const round = (n) => Math.round(n * 100) / 100

const bootstrap = (deltas) => {
  let seed = 4429
  const sample = () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
    return deltas[Math.floor((seed * deltas.length) / 4294967296)]
  }
  const estimates = Array.from({ length: 5000 }, () => median(deltas.map(sample)))
  return [0.025, 0.975].map((p) => round(percentile(estimates, p)))
}

const stats = (rows, field, baseline) => {
  const values = rows.flatMap((row) => row[field])
  const result = { median: round(median(values)), p95: round(percentile(values, 0.95)) }
  if (!baseline) return result
  const pct = rows.map((row, index) => {
    const trial = median([row[field]].flat())
    const reference = median([baseline[index][field]].flat())
    return (trial / reference - 1) * 100
  })
  return { ...result, pairedChangePct: round(median(pct)), ci95Pct: bootstrap(pct) }
}

const byPair = (rows) => rows.toSorted((a, b) => a.pair - b.pair)

const reportGroup = (trials) => {
  const {
    agent,
    sessions,
    version,
    node,
    model,
    workload,
    layer = "runner",
    baseline = "regular"
  } = trials[0]
  assert(["runner", "server"].includes(layer), "unknown benchmark layer")
  assert(["text", "mcp", "cancel", "idle"].includes(workload), "unknown benchmark workload")
  assert(agent && version && model && node, "missing version or model")
  const runner = layer === "runner"
  assert(["regular", "wire", "shared-wire"].includes(baseline))
  if (baseline !== "regular") assert(runner)
  if (baseline === "shared-wire") assert.equal(agent, "codex")
  const names = [baseline, baseline === "shared-wire" ? "shared" : "kit"]
  if (agent === "codex" && baseline === "regular") names.push("shared")
  const groups = Map.groupBy(trials, (row) => row.harness)
  assert.deepEqual(new Set(groups.keys()), new Set(names), "missing or unexpected variant")
  const cancel = workload === "cancel"
  const idle = workload === "idle"
  if (idle) assert.equal(sessions, 4)
  assert(cancel ? sessions === 2 : sessions === 1 || sessions === 4, "wrong chat count")
  if (!runner) assert(workload === "text", "unsupported server workload")
  let fields = ["first", "follow", "batchMs", "rssMiB", "workers"]
  if (cancel) fields = ["peerFirst", "cancelMs", "rssMiB", "workers"]
  if (idle) fields = ["warm", "wake", "rssMiB", "workers"]
  if (sessions > 1 && !cancel && !idle) fields.push("additional")
  if (runner && !cancel && !idle) {
    fields.push("setup", "turn", "batchFirst", "resume")
    if (sessions > 1) fields.push("additionalResume")
  }
  if (!runner) fields.push("setup")
  const reference = byPair(groups.get(baseline))
  const repeats = reference.length
  const variants = {}
  const restMs = {}
  for (const name of names) {
    const rows = byPair(groups.get(name))
    assert.equal(rows.length, repeats, "incomplete benchmark")
    const rest = rows[0].restMs ?? 0
    assert(Number.isSafeInteger(rest) && rest >= 0 && rest <= 2_147_483_647)
    if (rest) {
      assert(!runner, "only server trials support an extra pause")
      restMs[name] = rest
    }
    for (const [index, row] of rows.entries()) {
      checkActivity(row)
      assert.equal(row.restMs ?? 0, rest, "mixed pauses within a benchmark variant")
      assert.equal(row.pair, index + 1, "expected exactly one trial per round")
      assert.equal(row.version, version)
      assert.equal(row.model, model)
      assert.equal(row.node, node)
      assert.equal(row.workers, expectedWorkers(row))
      let perChat = runner ? 5 : 3
      if (cancel || idle) perChat = 2
      const turns = sessions * perChat
      assert.equal(row.toolCalls, workload === "mcp" ? turns : 0)
      assert.equal(row.requests, turns + row.toolCalls)
      assert(Number.isSafeInteger(row.titles) && row.titles >= 0)
      if (agent === "codex") {
        assert.equal(row.titles, sessions)
        assert.equal(row.searches, workload === "mcp" ? sessions : 0)
      }
      if (cancel) {
        assert(["retire", "reusable"].includes(row.state), "missing cancellation outcome")
        assert.equal(row.state, reference[index].state, "post-cancel state changed")
      }
      for (const field of fields) {
        const values = [row[field]].flat()
        const lengths = {
          wake: sessions - 1,
          additional: sessions - 1,
          additionalResume: sessions - 1,
          follow: sessions * (runner ? 2 : 1),
          turn: sessions * 2,
          setup: runner ? 1 : sessions,
          batchFirst: sessions
        }
        assert.equal(values.length, lengths[field] ?? 1, field)
        assert(
          values.every((v) => Number.isFinite(v) && v > 0),
          field
        )
      }
    }
    const paired = runner && name !== baseline ? reference : undefined
    variants[name] = Object.fromEntries(fields.map((field) => [field, stats(rows, field, paired)]))
  }
  const retired = cancel ? { retired: reference.filter((r) => r.state === "retire").length } : {}
  return {
    layer,
    baseline,
    agent,
    model,
    version,
    node,
    sessions,
    workload,
    repeats,
    ...retired,
    ...(Object.keys(restMs).length && { restMs }),
    variants
  }
}

const key = (row) =>
  [row.layer ?? "runner", row.agent, row.sessions, row.workload, row.baseline ?? "regular"].join(
    "/"
  )

const report = (rows) => {
  assert(rows.length, "pass one or more benchmark JSONL files")
  const groups = Map.groupBy(rows, key)
  const total = (field) => rows.reduce((sum, row) => sum + row[field], 0)
  return {
    trials: rows.length,
    prompts: total("requests") - total("toolCalls"),
    tools: total("toolCalls"),
    toolSearches: rows.reduce((sum, row) => sum + (row.searches ?? 0), 0),
    titles: total("titles"),
    results: Array.from(groups.values(), reportGroup)
  }
}

if (import.meta.main) {
  const rows = process.argv.slice(2).flatMap((file) =>
    readFileSync(file, "utf8")
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line))
  )
  console.log(JSON.stringify(report(rows), null, 2))
}

export { report }
