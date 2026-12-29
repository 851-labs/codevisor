import assert from "node:assert/strict"
import { Buffer } from "node:buffer"
import { spawnSync } from "node:child_process"
import { hash } from "node:crypto"
import { appendFile, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises"
import { createRequire } from "node:module"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"

import { reviewTransition } from "./review.mjs"

const sharp = createRequire(new URL("../../server/package.json", import.meta.url))("sharp")
const script = join(import.meta.dirname, "review.mjs")
const isToolbar = ({ name }) => name === "toolbar"
const times = [-4, 5, 20, 40, 65, 88, 115]
const curve = [80, 80, 145, 116, 185, 185, 185]
const pane = { name: "pane", x: 40, y: 0, width: 40, height: 80 }
const toolbar = { name: "toolbar", x: 0, y: 0, width: 40, height: 80 }
const slot = { name: "toggle", x: 10, y: 10, width: 8, height: 8 }

test("the CLI joins a reversing curve to the exact three reviewed pairs at 2×", async (t) => {
  const evidence = await example(t)
  const { status, report } = await evidence.run()
  assert.equal(status, 0, report.issues.join("\n"))
  assert.equal(report.ok, true)
  assert.equal(report.manifestSha256, evidence.review.manifest.sha256)
  assert.equal(report.quiet.reference.startMs, 65)
  assert.equal(report.quiet.candidate.elapsedMs, 50)
  assert.deepEqual(
    report.checkpoints.map((point) => point.index),
    [0, 2, 6]
  )
  for (const { index, report: frame } of report.checkpoints) {
    const pair = report.transition.pairs[index]
    assert.equal(frame.reference.sha256, pair.referenceSha256)
    assert.equal(frame.candidateSha256, pair.candidateSha256)
    assert.equal(frame.icons[0].ok, true)
    assert.equal(frame.raw.changed, 1)
    assert.equal(frame.regions.find(({ name }) => name === "toolbar").raw.changed, 1)
  }
})

test("a mirrored icon with matching bounds and weight fails its settled artwork pin", async (t) => {
  const evidence = await example(t, { wrongIcon: 6 })
  const { status, report } = await evidence.run()
  assert.equal(status, 1)
  assert.equal(report.ok, false)
  assert.equal(report.transition.ok, true)
  assert.match(report.issues[0], /^toolbar candidate still moving in quiet tail/)
  assert.deepEqual(report.issues.slice(1), [
    "Checkpoint 6: Icon toggle failed measurement.",
    "toolbar candidate quiet tail drift 200 > 2."
  ])
  const icon = report.checkpoints.at(-1).report.icons[0]
  assert.deepEqual(icon.issues, ["toggle artwork differs from the reviewed Blood strokes"])
})

test("each checkpoint enforces local raw budgets even when the frame passes", async (t) => {
  const evidence = await example(t, { scale: 1 })
  for (const fixture of evidence.fixtures) fixture.regions[0].budgets.raw.changed = 0
  await evidence.pin()
  const report = await evidence.check()
  assert.equal(report.ok, false)
  assert.deepEqual(report.issues, [
    "Checkpoint 0: toolbar.raw changed 1 > 0",
    "Checkpoint 2: toolbar.raw changed 1 > 0",
    "Checkpoint 6: toolbar.raw changed 1 > 0"
  ])
})

test("transition failures survive passing checkpoint comparisons", async (t) => {
  const evidence = await example(t)
  evidence.manifest.regions[1].raw.max = 0
  await evidence.pin()
  const report = await evidence.check()
  assert.equal(report.ok, false)
  assert.ok(report.checkpoints.every((point) => point.report.ok))
  assert.match(report.issues.join("\n"), /toolbar frame 3 max 1 > 0/)
})

test("re-encoding a complete copy cannot establish independent captures", async (t) => {
  const evidence = await example(t, { identical: true })
  const report = await evidence.check()
  assert.equal(report.transition.ok, true)
  assert.equal(report.ok, false)
  assert.deepEqual(report.issues, ["The entire decoded sequence is identical across sources."])
})

test("matching checkpoints allow a different sample within quiet limits", async (t) => {
  const evidence = await example(t, { identical: true, excursion: 2 })
  const report = await evidence.check()
  assert.equal(report.ok, true, report.issues.join("\n"))
  assert.ok(report.checkpoints.every((point) => point.report.raw.changed === 0))
  assert.equal(report.quiet.candidate.regions[0].peakDelta, 2)
  assert.equal(report.quiet.reference.regions[0].peakDelta, 0)
})

test("pre-event time and the quiet period cannot pad the declared duration", async (t) => {
  const evidence = await example(t)
  evidence.manifest.candidate.frames[4].atMs = 64
  await evidence.pin()
  const report = await evidence.check()
  assert.equal(report.transition.ok, true)
  assert.deepEqual(report.issues, ["candidate tail starts before minDurationMs."])
})

test("each clock must actually observe the requested quiet span", async (t) => {
  const evidence = await example(t)
  evidence.manifest.reference.frames[6].atMs = 114
  await evidence.pin()
  const report = await evidence.check()
  assert.equal(report.transition.ok, true)
  assert.deepEqual(report.issues, ["reference quiet tail spans only 49 ms."])
})

test("matching animations still fail when both clips end mid-action", async (t) => {
  const evidence = await example(t, { values: [80, 80, 145, 116, 185, 195, 198] })
  const report = await evidence.check()
  assert.equal(report.transition.ok, true)
  assert.ok(report.checkpoints.every((point) => point.report.ok))
  assert.equal(report.ok, false)
  assert.match(report.issues.join("\n"), /pane reference still moving/)
  assert.match(report.issues.join("\n"), /pane candidate still moving/)
})

test("the explicit rate cap catches movement below the activity threshold", async (t) => {
  const evidence = await example(t, { values: [80, 80, 145, 116, 185, 186, 185] })
  const report = await evidence.check()
  assert.equal(report.transition.ok, true)
  assert.equal(report.transition.regions[0].intervals[4].candidate.active, false)
  assert.equal(report.quiet.candidate.regions[0].peakDelta, 1)
  assert.match(report.issues.join("\n"), /pane candidate still moving/)
})

test("a local excursion between settled samples fails even below the rate cap", async (t) => {
  const evidence = await example(t, { excursion: 3 })
  const report = await evidence.check()
  assert.equal(report.transition.ok, true)
  assert.deepEqual(report.issues, ["pane candidate quiet tail drift 3 > 2."])
})

test("a stationary toolbar stays fixed between motion checkpoints", async (t) => {
  const evidence = await example(t, { wrongIcon: 3 })
  const report = await evidence.check()
  assert.equal(report.transition.ok, true, report.transition.issues.join("\n"))
  assert.ok(report.checkpoints.every((point) => point.report.ok))
  assert.deepEqual(report.issues, ["toolbar candidate stationary drift 200 > 2."])
})

test("a stationary toolbar cannot briefly mirror its icon in the quiet tail", async (t) => {
  const evidence = await example(t, { wrongIcon: 5 })
  const report = await evidence.check()
  assert.equal(report.transition.ok, true, report.transition.issues.join("\n"))
  assert.deepEqual(
    report.checkpoints.map(({ index, report: frame }) => [index, frame.ok]),
    [
      [0, true],
      [2, true],
      [6, true]
    ]
  )

  assert.equal(report.ok, false)
  assert.equal(report.quiet.reference.regions.find(isToolbar).peakDelta, 0)
  assert.equal(report.quiet.candidate.regions.find(isToolbar).peakDelta, 200)
  assert.match(report.issues.join("\n"), /toolbar candidate quiet tail drift 200 > 2/)
})

test("a moving checkpoint must catch the same region active on both sides", async (t) => {
  const evidence = await example(t, { values: [80, 80, 81, 116, 185, 185, 185] })
  const { candidate, regions } = evidence.manifest
  candidate.frames[2].atMs = 19
  Object.assign(regions[0].motion, { maxOnsetMs: 21, minOverlap: 0.75 })
  await evidence.pin()
  const report = await evidence.check()
  assert.equal(report.transition.ok, true, report.transition.issues.join("\n"))
  const interval = report.transition.regions[0].intervals[1]
  assert.equal(interval.reference.active, false)
  assert.equal(interval.candidate.active, true)
  assert.equal(report.ok, false)
  assert.match(report.issues.join("\n"), /Checkpoint 2 lacks intermediate motion/)
})

test("a stationary or already finished sample cannot stand in for motion", async (t) => {
  for (const moving of [1, 3]) {
    const evidence = await example(t, { moving, values: [80, 80, 145, 116, 116, 116, 116] })
    const report = await evidence.check()
    assert.equal(report.transition.ok, true)
    assert.match(report.issues.join("\n"), /lacks intermediate motion on both sides/)
  }
})

test("staggered movers need evidence in each active phase", async (t) => {
  const evidence = await example(t, { staggered: true })
  const missing = await evidence.check()
  assert.equal(missing.transition.ok, true)
  assert.deepEqual(missing.issues, ["toolbar needs a moving checkpoint."])

  evidence.review.checkpoints.splice(2, 0, checkpoint(3))
  evidence.fixtures.splice(2, 0, staticFixture(evidence.manifest, 3))
  await evidence.pin()
  const report = await evidence.check()
  assert.equal(report.ok, true, report.issues.join("\n"))
})

test("pins cover the original JSON bytes including whitespace", async (t) => {
  const evidence = await example(t)
  await appendFile(join(evidence.directory, "frame-2.json"), "\n")
  await assert.rejects(evidence.check(), /SHA256 mismatch.*frame-2.json/)
  await appendFile(join(evidence.directory, "clip/manifest.json"), " ")
  await assert.rejects(evidence.check(), /SHA256 mismatch.*manifest.json/)
})

test("a valid fixture for another reference frame cannot be substituted", async (t) => {
  const evidence = await example(t)
  evidence.fixtures[1].reference.sha256 = evidence.manifest.reference.frames[3].sha256
  await evidence.pin()
  await assert.rejects(evidence.check(), /Checkpoint 2 reference SHA256 mismatch/)
})

test("a shared jump at event zero fails a stationary region", async (t) => {
  const evidence = await example(t, { instantToolbar: true })
  evidence.manifest.reference.frames[1].atMs = 0
  evidence.manifest.candidate.frames[1].atMs = 0
  await evidence.pin()
  const report = await evidence.check()
  assert.equal(report.ok, false)
  assert.deepEqual(report.issues, [
    "toolbar reference moved in a stationary region",
    "toolbar candidate moved in a stationary region",
    "toolbar reference stationary drift 80 > 2.",
    "toolbar candidate stationary drift 80 > 2."
  ])
})

test("motion after a checkpoint must include a common active interval", async (t) => {
  const evidence = await example(t, { values: [80, 130, 180, 181, 182, 182, 182] })
  const { reference, candidate, regions } = evidence.manifest
  regions[0].motion.activeRate = 0.15
  const samples = [-4, 25, 55, 59, 65, 88, 115]
  for (const [i, atMs] of samples.entries()) {
    reference.frames[i].atMs = atMs
    candidate.frames[i].atMs = i === 3 ? 61 : atMs
  }
  await evidence.pin()
  const report = await evidence.check()
  assert.equal(report.transition.ok, true, report.issues.join("\n"))
  assert.equal(report.ok, false)
  assert.match(report.issues.join("\n"), /Checkpoint 2 lacks intermediate motion/)
})

test("strict plans reject ambiguous, incomplete and vacuous requirements", async (t) => {
  const evidence = await example(t)
  const cases = [
    [(r) => (r.reviewed = false), /independently reviewed/],
    [(r) => (r.fps = 60), /Unknown review.fps/],
    [(r) => (r.scale = 1), /Review scale/],
    [(r) => (r.minDurationMs = 0), /minDurationMs/],
    [(r) => (r.quiet.minMs = 49), /quiet.minMs/],
    [(r) => (r.quiet.maxRate = 0.011), /quiet.maxRate/],
    [(r) => (r.quiet.maxDelta = 3), /quiet.maxDelta/],
    [(r) => delete r.quiet.maxRate, /Missing quiet.maxRate/],
    [(r) => (r.quiet.fromIndex = 5), /two quiet intervals/],
    [(r) => (r.requiredIcons = []), /nonempty requiredIcons/],
    [(r) => r.requiredIcons.push(r.requiredIcons[0]), /Duplicate required icon/],
    [(r) => (r.requiredIcons[0].region = "pane"), /toggle outside region pane/],
    [(r) => r.checkpoints.splice(1, 1), /baseline, moving and settled/],
    [(r) => (r.checkpoints[0].index = 1), /frame zero/],
    [(r) => (r.checkpoints[2].index = 5), /final frame/],
    [(r) => (r.checkpoints[1].index = 0), /strictly increasing/],
    [(r) => (r.checkpoints[1].index = 4), /must precede the tail/],
    [(r) => (r.checkpoints[1].sha256 = "A".repeat(64)), /checkpoint.sha256/]
  ]
  for (const [change, message] of cases) {
    const review = structuredClone(evidence.review)
    change(review)
    await assert.rejects(evidence.check(review), message)
  }
})

test("a pinned fixture must cover all controls with the reviewed geometry and icons", async (t) => {
  const evidence = await example(t)
  const original = evidence.fixtures[0]
  const cases = [
    [(f) => (f.scale = 1), /Checkpoint 0 scale mismatch/],
    [(f) => (f.reference.width += 2), /dimension mismatch/],
    [(f) => f.regions.pop(), /full transition region set/],
    [(f) => (f.regions[1].x = 0), /different geometry for pane/],
    [(f) => f.slots.pop(), /full required icon set/],
    [(f) => delete f.slots[0].artworkSha256, /Missing pinned artwork/],
    [(f) => delete f.regions[0].budgets.nonIcon, /Missing toolbar.budgets.nonIcon/]
  ]
  for (const [change, message] of cases) {
    evidence.fixtures[0] = structuredClone(original)
    change(evidence.fixtures[0])
    await evidence.pin()
    await assert.rejects(evidence.check(), message)
  }
})

test("renaming the same rectangle never supplies two required regions", async (t) => {
  const evidence = await example(t)
  evidence.manifest.regions[1].x = 40
  await evidence.pin()
  await assert.rejects(evidence.check(), /Duplicate region geometry/)
})

test("duplicate keys cannot override reviewed limits", async (t) => {
  const evidence = await example(t)
  const text = JSON.stringify(evidence.review).replace("{", '{"scale":1,')
  await writeFile(evidence.path, text)
  await assert.rejects(reviewTransition(evidence.path), /Duplicate JSON key scale/)
})

async function example(t, options = {}) {
  const directory = await mkdtemp(join(tmpdir(), "blood-review-"))
  t.after(() => rm(directory, { recursive: true, force: true }))
  const path = join(directory, "review.json")
  const clip = join(directory, "clip")
  await mkdir(clip)
  const manifest = await recording(clip, options)
  const review = {
    reviewed: true,
    manifest: { path: "clip/manifest.json" },
    scale: manifest.scale,
    minDurationMs: 65,
    quiet: { fromIndex: 4, minMs: 50, maxRate: 0.01, maxDelta: 2 },
    requiredIcons: [{ name: "toggle", region: "toolbar" }],
    checkpoints: [0, options.moving ?? 2, 6].map(checkpoint)
  }
  const fixtures = review.checkpoints.map(({ index }) => staticFixture(manifest, index))
  async function pin() {
    await writePinned(directory, review.manifest, manifest)
    for (const [index, point] of review.checkpoints.entries())
      await writePinned(directory, point, fixtures[index])
  }
  await pin()
  return {
    directory,
    path,
    review,
    manifest,
    fixtures,
    pin,
    async check(plan = review) {
      await writeFile(path, JSON.stringify(plan))
      return reviewTransition(path)
    },
    async run() {
      await writeFile(path, JSON.stringify(review))
      const child = spawnSync(process.execPath, [script, path], { encoding: "utf8" })
      if (child.error) throw child.error
      assert.ok(child.stdout, child.stderr)
      return { status: child.status, report: JSON.parse(child.stdout) }
    }
  }
}

async function writePinned(directory, pin, value) {
  const text = JSON.stringify(value)
  pin.sha256 = hash("sha256", text)
  await writeFile(join(directory, pin.path), text)
}

function checkpoint(index) {
  return { index, path: `frame-${index}.json` }
}

function staticFixture({ reference, scale }, index) {
  const { width, height } = reference
  const sha256 = reference.frames[index].sha256
  const budget = { mae: 1, changed: 40, changedPercent: 1, max: 200, p99: 0 }
  const budgets = { raw: { ...budget }, nonIcon: { ...budget } }
  const regions = [toolbar, pane].map((area) => ({ ...area, budgets: structuredClone(budgets) }))
  const mask = Buffer.alloc((8 * scale) ** 2 * 4)
  for (let y = 2 * scale; y < 6 * scale; y++) {
    const x = Math.floor(y / scale) * scale
    for (let column = x; column < x + scale; column++)
      mask.set([200, 230, 230, 230], 4 * (y * 8 * scale + column))
  }
  const slots = [{ ...slot, artworkSha256: hash("sha256", mask) }]
  return { reviewed: true, reference: { width, height, sha256 }, scale, slots, regions, budgets }
}

async function recording(directory, options) {
  const scale = options.scale ?? 2
  const width = 80 * scale
  const height = 80 * scale
  const canvas = { directory, scale, width, height }
  const reference = await capture(canvas, "swift", options)
  const candidate = await capture(canvas, "blood", options)
  const requiredRegions = ["pane", "toolbar"]
  return {
    reviewed: true,
    event: "toggle",
    scale,
    maxGapMs: 30,
    maxSkewMs: 3,
    reference: { ...reference, width, height, requiredRegions },
    candidate,
    regions: [region(pane, true), region(toolbar, Boolean(options.staggered))]
  }
}

function region(area, expected) {
  const raw = { mae: 1, max: 200, changedPercent: 1 }
  const motion = {
    expected,
    activeRate: 0.05,
    maxRateError: 0.2,
    maxRelativeError: expected ? 0.2 : 1,
    maxOnsetMs: 3,
    minOverlap: 0.8
  }
  return { ...area, raw, motion }
}

async function capture(canvas, sourceId, options) {
  const { directory, width, height } = canvas
  const frames = []
  const candidate = sourceId === "blood"
  const compressionLevel = candidate ? 9 : 0
  for (const [index, atMs] of times.entries()) {
    const data = pixels(canvas, index, candidate, options)
    const image = sharp(data, { raw: { width, height, channels: 3 } })
    const bytes = await image.png({ compressionLevel }).toBuffer()
    const path = `${sourceId}-${index}.png`
    await writeFile(join(directory, path), bytes)
    const frame = { path, atMs }
    if (!candidate) frame.sha256 = hash("sha256", bytes)
    frames.push(frame)
  }
  return { sourceId, buildId: `${sourceId}-1`, frames }
}

function pixels({ scale, width, height }, index, candidate, options) {
  const data = Buffer.alloc(width * height * 3, 30)
  const value = (options.values ?? curve)[index]
  for (let row = 0; row < height; row++) {
    const start = row * width * 3
    data.fill(value, start + 40 * scale * 3, start + width * 3)
    if (options.instantToolbar && index > 0 && row >= 40 * scale)
      data.fill(110, start, start + 40 * scale * 3)
    if (options.staggered && row >= 40 * scale)
      data.fill([30, 30, 30, 80, 130, 130, 130][index], start, start + 40 * scale * 3)
  }
  for (let i = 0; i < 4; i++) {
    const x = candidate && options.wrongIcon === index ? 15 - i : 12 + i
    for (let y = (12 + i) * scale; y < (13 + i) * scale; y++) {
      const start = (y * width + x * scale) * 3
      data.fill(230, start, start + scale * 3)
    }
  }
  if (candidate && !options.identical) data[0]++
  if (candidate && options.excursion && index === 5) data[data.length - 1] += options.excursion
  return data
}
