import assert from "node:assert/strict"
import { readFileSync } from "node:fs"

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
  const { agent, sessions, version, node, model, workload, layer = "runner" } = trials[0]
  assert(["runner", "server"].includes(layer), "unknown benchmark layer")
  assert(["text", "mcp", "cancel"].includes(workload), "unknown benchmark workload")
  assert(agent && version && model && node, "missing version or model")
  const runner = layer === "runner"
  const names = ["regular", "kit"]
  if (agent === "codex") names.push("shared")
  const groups = Map.groupBy(trials, (row) => row.harness)
  assert.deepEqual(new Set(groups.keys()), new Set(names), "missing or unexpected variant")
  const cancel = workload === "cancel"
  assert(cancel ? sessions === 2 : sessions === 1 || sessions === 4, "wrong chat count")
  if (!runner) assert(workload === "text", "unsupported server workload")
  const fields = cancel
    ? ["peerFirst", "cancelMs", "rssMiB", "workers"]
    : ["first", "follow", "batchMs", "rssMiB", "workers"]
  if (sessions > 1 && !cancel) fields.push("additional")
  if (runner && !cancel) {
    fields.push("setup", "turn", "batchFirst", "resume")
    if (sessions > 1) fields.push("additionalResume")
  }
  if (!runner) fields.push("setup")
  const reference = byPair(groups.get("regular"))
  const repeats = reference.length
  const variants = {}
  for (const name of names) {
    const rows = byPair(groups.get(name))
    assert.equal(rows.length, repeats, "incomplete benchmark")
    for (const [index, row] of rows.entries()) {
      assert.equal(row.pair, index + 1, "expected exactly one trial per round")
      assert.equal(row.version, version)
      assert.equal(row.model, model)
      assert.equal(row.node, node)
      assert.equal(row.workers, name === "shared" ? 1 : sessions)
      let perChat = runner ? 5 : 3
      if (cancel) perChat = 2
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
    const paired = runner && name !== "regular" ? reference : undefined
    variants[name] = Object.fromEntries(fields.map((field) => [field, stats(rows, field, paired)]))
  }
  const retired = cancel ? { retired: reference.filter((r) => r.state === "retire").length } : {}
  return { layer, agent, model, version, node, sessions, workload, repeats, ...retired, variants }
}

const key = (row) => [row.layer ?? "runner", row.agent, row.sessions, row.workload].join("/")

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
