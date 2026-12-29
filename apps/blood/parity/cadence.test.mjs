import assert from "node:assert/strict"
import { test } from "node:test"

import { diagnoseCadence } from "./cadence.mjs"

const limits = { maxGapMs: 20, maxSkewMs: 3 }

test("preserves fractional VFR measurements and inclusive timing boundaries", () => {
  const referenceMs = Object.freeze([-3, 0, 19.5, 20.5])
  const candidateMs = Object.freeze([0, 1, 21, 23.5])
  const result = diagnoseCadence({ ...limits, referenceMs, candidateMs })

  assert.deepEqual(result, {
    status: "aligned",
    pairs: [
      { index: 0, referenceMs: -3, candidateMs: 0, skewMs: 3 },
      { index: 1, referenceMs: 0, candidateMs: 1, skewMs: 1 },
      { index: 2, referenceMs: 19.5, candidateMs: 21, skewMs: 1.5 },
      { index: 3, referenceMs: 20.5, candidateMs: 23.5, skewMs: 3 }
    ],
    firstFailure: null,
    failures: []
  })
})

test("a middle omission exposes the first gap, shifted times and unmatched tail", () => {
  const referenceMs = [-5, 5, 16, 28, 39, 50, 61]
  const candidateMs = [-4, 6, 28, 39, 50]
  const result = diagnoseCadence({ ...limits, referenceMs, candidateMs })

  const first = {
    index: 2,
    referenceMs: 16,
    candidateMs: 28,
    skewMs: 12,
    issues: [{ side: "candidate", reason: "gap", previousMs: 6, gapMs: 22 }, { reason: "skew" }]
  }
  const missing = [{ side: "candidate", reason: "missing-frame" }]
  assert.equal(result.status, "inconclusive")
  assert.deepEqual(result.pairs, [])
  assert.deepEqual(result.firstFailure, first)
  assert.deepEqual(result.failures, [
    first,
    { index: 3, referenceMs: 28, candidateMs: 39, skewMs: 11, issues: [{ reason: "skew" }] },
    { index: 4, referenceMs: 39, candidateMs: 50, skewMs: 11, issues: [{ reason: "skew" }] },
    { index: 5, referenceMs: 50, candidateMs: null, issues: missing },
    { index: 6, referenceMs: 61, candidateMs: null, issues: missing }
  ])
})

test("later agreement cannot erase earlier skew or consume an extra candidate", () => {
  const referenceMs = [-3, 5, 16, 26]
  const candidateMs = [-3, 9, 16, 26, 27]
  const result = diagnoseCadence({ ...limits, referenceMs, candidateMs })

  assert.equal(result.status, "inconclusive")
  assert.deepEqual(result.failures, [
    { index: 1, referenceMs: 5, candidateMs: 9, skewMs: 4, issues: [{ reason: "skew" }] },
    {
      index: 4,
      referenceMs: null,
      candidateMs: 27,
      issues: [{ side: "reference", reason: "missing-frame" }]
    }
  ])
})

test("equal clocks cannot hide bad intervals on either side", () => {
  const times = [-1, 1, 1, 0, 0.5, 21]
  const result = diagnoseCadence({ ...limits, referenceMs: times, candidateMs: [...times] })

  assert.equal(result.status, "inconclusive")
  assert.deepEqual(
    result.failures.map(({ index }) => index),
    [2, 3, 4, 5]
  )
  for (const side of ["reference", "candidate"]) {
    const gaps = result.failures.map(
      ({ issues }) => issues.find((issue) => issue.side === side).gapMs
    )
    assert.deepEqual(gaps, [0, -1, 0.5, 20.5])
  }
})

test("a missing sample stays at its index without measuring across the hole", () => {
  const referenceMs = [-4, 5, 17, 28]
  const candidateMs = [-4, 5, 17, 28]
  Reflect.deleteProperty(candidateMs, "2")
  const result = diagnoseCadence({ ...limits, referenceMs, candidateMs })

  assert.equal(result.status, "inconclusive")
  assert.deepEqual(result.failures, [
    {
      index: 2,
      referenceMs: 17,
      candidateMs: null,
      issues: [{ side: "candidate", reason: "missing-frame" }]
    }
  ])
})

test("identifies unbracketed events, invalid samples and out-of-range times by index", () => {
  for (const [times, index, reason] of [
    [[1, 2, 3], 0, "event-not-bracketed"],
    [[-3, -1, 3], 1, "event-not-bracketed"],
    [[-21, 0, 10], 0, "time-out-of-range"],
    [[-2, 0, 12001], 2, "time-out-of-range"],
    [[-2, NaN, 7], 1, "invalid-time"],
    [[-2, 0, Infinity], 2, "invalid-time"],
    [[-2, 0, "7"], 2, "invalid-time"],
    [[-2, 0, undefined], 2, "invalid-time"]
  ]) {
    const result = diagnoseCadence({
      ...limits,
      referenceMs: structuredClone(times),
      candidateMs: times
    })
    assert.equal(result.status, "inconclusive")
    assert.equal(result.firstFailure.index, index)
    assert.deepEqual(result.firstFailure.issues[0], { side: "reference", reason })
  }
})

function sameCadence(times) {
  return diagnoseCadence({ ...limits, referenceMs: times, candidateMs: [...times] })
}

test("enforces the transition sample window without truncating excess times", () => {
  const check = sameCadence
  assert.equal(check([]).firstFailure.reason, "too-few-frames")
  assert.equal(check([-1, 0]).firstFailure.reason, "too-few-frames")

  const times = Array.from({ length: 600 }, (_, index) => index - 1)
  assert.equal(check(times).pairs.length, 600)
  const result = check([...times, 599, 600])
  assert.equal(result.status, "inconclusive")
  assert.deepEqual(
    result.failures.map(({ referenceMs }) => referenceMs),
    [599, 600]
  )
  assert.equal(result.firstFailure.issues[0].reason, "excess-frame")
})

test("requires separate arrays and explicit limits within the transition caps", () => {
  const input = { ...limits, referenceMs: [-2, 0, 1], candidateMs: [-2, 0, 1] }
  for (const [override, reason] of [
    [{ referenceMs: input.candidateMs }, "shared-timestamps"],
    [{ candidateMs: null }, "invalid-candidate"],
    [{ referenceMs: {} }, "invalid-reference"],
    [{ maxGapMs: 51 }, "invalid-max-gap"],
    [{ maxGapMs: 0, maxSkewMs: 0 }, "invalid-max-gap"],
    [{ maxGapMs: 50, maxSkewMs: 11 }, "invalid-max-skew"],
    [{ maxGapMs: 5 }, "invalid-max-skew"],
    [{ maxSkewMs: -1 }, "invalid-max-skew"],
    [{ maxSkewMs: undefined }, "invalid-max-skew"]
  ]) {
    const result = diagnoseCadence({ ...input, ...override })
    assert.equal(result.status, "inconclusive")
    assert.deepEqual(result.pairs, [])
    assert.equal(result.firstFailure.reason, reason)
  }
})
