import assert from "node:assert/strict"
import { Buffer } from "node:buffer"
import { hash } from "node:crypto"
import { copyFile, link, readdir, symlink, writeFile } from "node:fs/promises"
import { createRequire } from "node:module"
import { join } from "node:path"
import { test } from "node:test"

import { encode, fixture } from "./transition-fixtures.mjs"

const sharp = createRequire(new URL("../../server/package.json", import.meta.url))("sharp")
const unboundedRaw = { mae: 255, max: 255, changedPercent: 100 }

test("the CLI preserves signed times and accepts a step at 10% of peak movement", async (t) => {
  const values = [0, 0, 4, 44, 44]
  const { manifest, run } = await fixture(t, { scale: 1, reference: values, candidate: values })
  setTimes(manifest.reference, [-5, 5, 15, 25, 35])
  setTimes(manifest.candidate, [-5, 7, 17, 27, 37])
  const motion = manifest.regions[0].motion
  motion.maxOnsetMs = 2
  motion.minOverlap = 18 / 22

  const { status, report } = await run()
  assert.equal(status, 0, report.issues.join("\n"))
  assert.equal(report.ok, true)
  assert.equal(report.pairs[0].referenceMs, -5)
  assert.equal(report.pairs[2].candidateMs, 17)
  assert.equal(report.pairs[2].skewMs, 2)
  assert.equal(report.pairs[2].referenceSha256, manifest.reference.frames[2].sha256)
  assert.notEqual(report.pairs[2].candidateSha256, report.pairs[2].referenceSha256)

  const [pane, sidebar] = report.regions
  assert.deepEqual(
    pane.frames.map((frame) => frame.changed),
    [0, 0, 0, 0, 0]
  )
  assert.deepEqual(
    pane.intervals.map((step) => step.reference.rate),
    [0, 0.3, 3, 0]
  )
  assert.deepEqual(pane.summary, {
    referenceOnsetMs: 15,
    candidateOnsetMs: 17,
    onsetErrorMs: 2,
    activeOverlap: 18 / 22,
    relativeError: 0
  })
  assert.equal(sidebar.summary.activeOverlap, null)
  assert.equal(sidebar.summary.referenceOnsetMs, null)
  assert.equal(sidebar.summary.relativeError, null)
})

test("a failed CLI run keeps edge pixels, adjacent intervals and later regions", async (t) => {
  const { manifest, run } = await fixture(t, {
    change(data, index) {
      if (index === 2) data[data.length - 2] += 12
      if (index === 4) data[3] = 254
    }
  })
  manifest.regions[1].raw = unboundedRaw
  const { status, report } = await run()
  assert.equal(status, 1)
  assert.equal(report.ok, false)
  const [pane, sidebar] = report.regions
  assert.deepEqual(pane.frames[2], {
    index: 2,
    pixels: 4,
    mae: 1,
    max: 12,
    changed: 1,
    changedPercent: 25,
    alphaMismatches: 0
  })
  assert.deepEqual(
    pane.intervals.map((step) => step.rateError),
    [0, 0.075, 0.075, 0]
  )
  assert.equal(sidebar.frames[4].alphaMismatches, 1)
  assert.equal(sidebar.frames[4].mae, 0.25)
  assert.match(report.issues.join("\n"), /pane frame 2 mae 1 > 0/)
  assert.match(report.issues.join("\n"), /sidebar frame 4 has 1 alpha/)
})

test("a constant tint isolates each raw budget from motion checks", async (t) => {
  const { manifest, check } = await fixture(t, {
    change(data) {
      data[data.length - 2] += 12
    }
  })
  const limits = { mae: 1, max: 12, changedPercent: 25 }
  manifest.regions[0].raw = limits
  const exact = await check()
  assert.equal(exact.ok, true, exact.issues.join("\n"))
  assert.equal(exact.regions[0].summary.relativeError, 0)

  for (const key of Object.keys(limits)) {
    manifest.regions[0].raw = { ...limits, [key]: limits[key] - 0.001 }
    const report = await check()
    assert.equal(report.ok, false)
    assert.equal(report.issues.length, 5)
    assert.ok(report.issues.every((issue) => issue.includes(` ${key} `)))
  }
})

test("a one-pixel detour fails even with equal speeds and matching endpoints", async (t) => {
  const { check } = await fixture(t, {
    reference: [0, 0, 80, 0, 0],
    candidate: [0, 0, 80, 0, 0],
    paint(data, side, value) {
      const offset = side === "reference" ? data.length - 8 : data.length - 4
      data.fill(0, data.length - 8, data.length - 5)
      data.fill(0, data.length - 4, data.length - 1)
      data.fill(value, offset, offset + 3)
    }
  })
  const report = await check()
  const [pane] = report.regions
  assert.equal(report.ok, false)
  assert.equal(pane.frames[2].changed, 2)
  assert.equal(pane.frames[2].mae, 40)
  assert.equal(pane.intervals[1].reference.rate, 4.5)
  assert.equal(pane.intervals[1].candidate.rate, 4.5)
  assert.equal(pane.intervals[1].rateError, 3)
})

test("equal pixel sequences at different cadences use each measured interval", async (t) => {
  const { manifest, check } = await fixture(t)
  setTimes(manifest.candidate, [0, 10, 18, 30, 40])
  const limits = manifest.regions[0].motion
  limits.maxOnsetMs = 2
  limits.maxRateError = 0.74999
  limits.maxRelativeError = 0.2

  const report = await check()
  assert.equal(report.ok, false)
  assert.equal(report.issues.length, 1)
  assert.match(report.issues[0], /rate error 0.75/)
  const [pane] = report.regions
  assert.deepEqual(
    pane.intervals.map((step) => step.candidate.rate),
    [0, 3.75, 2.5, 0]
  )
  assert.equal(pane.summary.activeOverlap, 1)
  assert.equal(pane.summary.relativeError, 1.25 / 12.25)
})

test("reversed motion fails with both uniform and uneven sampling", async (t) => {
  const uniform = { reference: [100, 140, 100, 60, 100], candidate: [100, 60, 100, 140, 100] }
  const uneven = {
    times: [0, 1, 51, 101, 111],
    reference: [100, 120, 170, 120, 120],
    candidate: [100, 120, 70, 120, 120]
  }
  for (const { options, errors, relative } of [
    { options: uniform, errors: [6, 6, 6, 6], relative: 1 },
    { options: uneven, errors: [0, 1.5, 1.5, 0], relative: 5 / 6 }
  ]) {
    const { manifest, check } = await fixture(t, options)
    manifest.maxGapMs = 50
    allowTimingDifferences(manifest, { maxRateError: Math.max(...errors), maxRelativeError: 0.8 })

    const report = await check()
    const [pane] = report.regions
    assert.equal(report.ok, false)
    assert.deepEqual(report.issues, [`pane relative motion error ${relative} > 0.8`])
    assert.equal(pane.frames[0].changed, 0)
    assert.equal(pane.frames.at(-1).changed, 0)
    assert.equal(pane.summary.onsetErrorMs, 0)
    assert.equal(pane.summary.activeOverlap, 1)
    assert.equal(pane.summary.relativeError, relative)
    assert.deepEqual(
      pane.intervals.map((step) => step.rateError),
      errors
    )
  }
})

test("movement ending at zero cannot conceal disjoint post-event snaps", async (t) => {
  const values = [0, 1, 1, 81, 81]
  const { manifest, check } = await fixture(t, { reference: values, candidate: values })
  manifest.maxGapMs = 50
  manifest.maxSkewMs = 10
  manifest.regions[0].motion.minOverlap = 0.95
  setTimes(manifest.reference, [-50, 0, 10, 11, 30])
  setTimes(manifest.candidate, [-50, 0, 20, 21, 30])

  const report = await check()
  const [pane] = report.regions
  assert.equal(report.ok, false)
  assert.equal(pane.intervals[0].reference.rate, 0.015)
  assert.equal(pane.intervals[0].reference.active, false)
  assert.equal(pane.intervals[0].candidate.active, false)
  assert.equal(pane.summary.referenceOnsetMs, 11)
  assert.equal(pane.summary.candidateOnsetMs, 21)
  assert.equal(pane.summary.onsetErrorMs, 10)
  assert.equal(pane.summary.activeOverlap, 0)
  assert.equal(pane.summary.relativeError, 0)
  assert.deepEqual(pane.issues, [
    "reference needs two active intervals",
    "candidate needs two active intervals",
    "onset error 10 ms > 0 ms",
    "active overlap 0 < 0.95"
  ])
})

test("a small change before or after a snap cannot establish motion", async (t) => {
  const tooSmall = "needs two active intervals with at least 10% of peak movement each"
  const fastLeadIn = { times: [0, 10, 14, 34, 44], reference: [0, 0, 2, 80, 80] }
  for (const { options, issue, overlap } of [
    {
      options: { candidate: [0, 0, 80, 80, 80] },
      issue: "candidate needs two active intervals",
      overlap: 0.5
    },
    { options: { candidate: [0, 0, 79, 80, 80] }, issue: `candidate ${tooSmall}`, overlap: 1 },
    { options: fastLeadIn, issue: `reference ${tooSmall}`, overlap: 1 }
  ]) {
    const { manifest, check } = await fixture(t, options)
    allowTimingDifferences(manifest)
    const report = await check()
    assert.equal(report.ok, false)
    assert.deepEqual(report.issues, [`pane ${issue}`])
    assert.equal(report.regions[0].summary.activeOverlap, overlap)
  }
})

test("a snap across event zero cannot make a one-level follow-up meaningful", async (t) => {
  const values = [80, 180, 181, 181, 181]
  const times = [-4, 0.01, 10.01, 20, 30]
  const { check } = await fixture(t, { reference: values, candidate: values, times })
  const report = await check()
  const [pane] = report.regions
  assert.equal(pane.summary.activeOverlap, 1)
  assert.equal(pane.summary.relativeError, 0)

  const issue = "needs two active intervals with at least 10% of peak movement each"
  assert.deepEqual(report.issues, [`pane reference ${issue}`, `pane candidate ${issue}`])
  assert.equal(report.ok, false)
})

test("delayed motion fails onset even when overlap and rate errors are allowed", async (t) => {
  const { manifest, check } = await fixture(t, { candidate: [0, 0, 0, 40, 80] })
  allowTimingDifferences(manifest, { maxOnsetMs: 9.99 })
  const report = await check()
  assert.equal(report.ok, false)
  assert.deepEqual(report.issues, ["pane onset error 10 ms > 9.99 ms"])
  assert.equal(report.regions[0].summary.activeOverlap, 1 / 3)
})

test("the active union excludes pre-event time and pauses between changes", async (t) => {
  const { manifest, check } = await fixture(t, {
    times: [-5, 5, 15, 25, 35],
    reference: [0, 40, 40, 80, 80],
    candidate: [0, 40, 40, 40, 80]
  })
  allowTimingDifferences(manifest)
  const report = await check()
  assert.equal(report.ok, false)
  assert.equal(report.issues.length, 1)
  assert.match(report.issues[0], /active overlap/)
  assert.equal(report.regions[0].summary.activeOverlap, 1 / 5)
  assert.equal(report.regions[0].summary.relativeError, 2 / 3)
})

test("movement elsewhere cannot conceal a frozen candidate region", async (t) => {
  const { manifest, check } = await fixture(t, {
    candidate: [0, 0, 0, 0, 0],
    change(data, index) {
      data[0] = index * 10
    }
  })
  allowTimingDifferences(manifest)
  const report = await check()
  assert.equal(report.ok, false)
  assert.match(report.issues.join("\n"), /pane candidate is frozen/)
  assert.match(report.issues.join("\n"), /sidebar candidate moved/)
  const { summary } = report.regions[0]
  assert.equal(summary.candidateOnsetMs, null)
  assert.equal(summary.onsetErrorMs, null)
  assert.equal(summary.activeOverlap, 0)
  assert.equal(summary.relativeError, 1)
})

test("changes at the noise floor have measured speed but no observed onset", async (t) => {
  const { manifest, check } = await fixture(t, { candidate: [0, 0, 20, 40, 40] })
  allowTimingDifferences(manifest, { activeRate: 1.5 })
  const report = await check()
  assert.equal(report.ok, false)
  const [pane] = report.regions
  assert.equal(pane.intervals[1].candidate.rate, 1.5)
  assert.equal(pane.summary.referenceOnsetMs, 20)
  assert.equal(pane.summary.candidateOnsetMs, null)
  assert.equal(pane.summary.activeOverlap, 0)
  assert.equal(pane.summary.relativeError, 1 / 3)
  assert.match(report.issues.join("\n"), /candidate needs two active intervals/)
})

test("two frozen streams cannot validate a transition against a still reference", async (t) => {
  const still = [20, 20, 20]
  const { check } = await fixture(t, { reference: still, candidate: still })
  const report = await check()
  assert.equal(report.ok, false)
  assert.deepEqual(report.issues, ["pane reference is frozen", "pane candidate is frozen"])
  assert.equal(report.regions[0].summary.activeOverlap, null)
})

test("the review pins provenance, complete region coverage, scale and limits", async (t) => {
  const { manifest, check } = await fixture(t)
  const cases = [
    [(m) => (m.reviewed = false), /reviewed manifest/],
    [(m) => (m.event = " "), /trimmed event/],
    [(m) => (m.candidate.sourceId = "SWIFT"), /different sourceId/],
    [(m) => (m.candidate.buildId = "swift-build"), /different buildId/],
    [(m) => delete m.reference.buildId, /Missing reference.buildId/],
    [(m) => (m.candidate.sourceId = ""), /trimmed candidate.sourceId/],
    [(m) => (m.scale = 3), /scale 1 or 2/],
    [(m) => (m.reference.width = 5), /physical width/],
    [(m) => (m.reference.height = "4"), /physical height/],
    [(m) => delete m.reference.frames[1].sha256, /Missing reference\[1\].sha256/],
    [(m) => (m.reference.frames[2].sha256 = "abc"), /Invalid reference\[2\].sha256/],
    [(m) => (m.regions = []), /1 to 64 regions/],
    [(m) => m.regions.pop(), /Missing required regions: sidebar/],
    [(m) => delete m.reference.requiredRegions, /Missing reference.requiredRegions/],
    [(m) => m.reference.requiredRegions.push("pane"), /Duplicate requiredRegions/],
    [(m) => (m.regions[1].name = "pane"), /duplicate region/],
    [(m) => (m.regions[0].x = 3), /in-bounds/],
    [(m) => (m.regions[0].y = 0.5), /integer logical/],
    [(m) => (m.regions[0].width = 0), /in-bounds/],
    [(m) => (m.regions[0].motion.expected = false), /must expect motion/],
    [(m) => (m.regions[0].motion.minOverlap = 0), /minOverlap/],
    [(m) => (m.regions[0].motion.maxRelativeError = 1), /maxRelativeError/],
    [(m) => (m.regions[0].motion.activeRate = -1), /activeRate/],
    [(m) => (m.regions[0].raw.max = "0"), /Expected max/],
    [(m) => delete m.regions[1].raw.mae, /Missing sidebar.raw.mae/],
    [(m) => (m.candidate.frames[2].shift = 1), /Unknown candidate\[2\].shift/]
  ]

  await rejectInvalid(manifest, check, cases)
})

test("pairing rejects displaced origins, missing samples, reordering, gaps and skew", async (t) => {
  const { manifest, check } = await fixture(t)
  const cases = [
    [(m) => (m.maxGapMs = 51), /maxGapMs/],
    [(m) => (m.maxSkewMs = 11), /maxSkewMs/],
    [(m) => m.reference.frames.splice(2), /3 to 600 reference frames/],
    [(m) => m.candidate.frames.pop(), /equal frame counts/],
    [(m) => (m.candidate.frames[0].atMs = 1), /bracketing event time zero/],
    [(m) => (m.reference.frames[2].atMs = "20"), /reference\[2\].atMs/],
    [(m) => (m.candidate.frames[1].atMs = 0), /candidate\[1\] gap in ms/],
    [(m) => (m.reference.frames[2].atMs = 9), /reference\[2\] gap in ms/],
    [(m) => (m.candidate.frames[3].atMs = 41), /candidate\[3\] gap in ms/],
    [(m) => (m.reference.frames[4].atMs = 51), /reference\[4\] gap in ms/],
    [(m) => (m.candidate.frames[2].atMs = 22.01), /pair 2 skewMs/]
  ]

  await rejectInvalid(manifest, check, cases)
})

test("reference file hashes and physical size are checked again on every pair", async (t) => {
  const { directory, manifest, check } = await fixture(t)
  const reference = manifest.reference.frames[3]
  const candidate = manifest.candidate.frames[3]
  const wrongSize = await encode(Buffer.alloc(96, 255), 4, 6, 0)
  await writeFile(join(directory, candidate.path), wrongSize)
  await assert.rejects(check(), /candidate\[3\] is 4x6, expected 6x4/)

  await writeFile(join(directory, reference.path), wrongSize)
  await assert.rejects(check(), /reference\[3\] SHA256 differs/)
  reference.sha256 = hash("sha256", wrongSize)
  await assert.rejects(check(), /reference\[3\] is 4x6, expected 6x4/)
})

test("a non-PNG hidden behind a png extension cannot be scored", async (t) => {
  const { directory, check } = await fixture(t)
  const jpeg = await sharp(join(directory, "candidate-1.png")).jpeg().toBuffer()
  await writeFile(join(directory, "candidate-1.png"), jpeg)
  await assert.rejects(check(), /candidate\[1\] must be a still 8-bit PNG/)
})

test("no file can supply two frames, even through links or across sources", async (t) => {
  const { directory, manifest, check } = await fixture(t)
  const frame = manifest.candidate.frames[2]
  frame.path = "./candidate-0.png"
  await assert.rejects(check(), /candidate\[2\] reuses the file for candidate\[0\]/)
  await link(join(directory, "reference-0.png"), join(directory, "hard.png"))
  await symlink("reference-0.png", join(directory, "alias.png"))
  for (const path of ["alias.png", "hard.png"]) {
    frame.path = path
    await assert.rejects(check(), /candidate\[2\] reuses the file for reference\[0\]/)
  }
})

test("a copied PNG stream fails even with new files and different build labels", async (t) => {
  const { directory, manifest, check } = await fixture(t)
  for (const [index, frame] of manifest.reference.frames.entries()) {
    const candidate = manifest.candidate.frames[index]
    await copyFile(join(directory, frame.path), join(directory, candidate.path))
  }
  const report = await check()
  assert.equal(report.ok, false)
  assert.equal(report.issues.length, 1)
  assert.match(report.issues[0], /byte-identical/)
  assert.equal(report.regions[0].summary.relativeError, 0)
})

test("the CLI rejects output arguments without creating files", async (t) => {
  const { directory, run } = await fixture(t)
  const before = await readdir(directory)
  const { status, report } = await run("--diff", "output.png")
  assert.equal(status, 1)
  assert.match(report.issues[0], /Usage/)
  assert.deepEqual((await readdir(directory)).toSorted(), before.toSorted())
})

async function rejectInvalid(manifest, check, cases) {
  for (const [change, message] of cases) {
    const copy = structuredClone(manifest)
    change(copy)
    await assert.rejects(check(copy), message)
  }
}

function allowTimingDifferences(manifest, limits = {}) {
  const pane = manifest.regions[0]
  pane.raw = unboundedRaw
  const relaxed = { maxRateError: 10, maxRelativeError: 0.9, maxOnsetMs: 10, minOverlap: 0.25 }
  Object.assign(pane.motion, relaxed, limits)
}

function setTimes(sequence, times) {
  for (const [index, frame] of sequence.frames.entries()) frame.atMs = times[index]
}
