export const minFrames = 3
export const maxFrames = 600
const maxGap = 50
const maxSkew = 10

export function pairedSamples(input) {
  const { pairs, firstFailure } = diagnoseCadence(input)
  if (!firstFailure) return pairs
  const { index, issues } = firstFailure
  const { side, reason } = issues?.[0] ?? firstFailure
  if (reason === "invalid-max-gap") throw new Error("Invalid maxGapMs.")
  if (reason === "invalid-max-skew") throw new Error("Invalid maxSkewMs.")
  if (reason === "missing-frame") throw new Error("One-to-one pairing requires equal frame counts.")
  if (reason === "event-not-bracketed")
    throw new Error(`${side} needs a baseline bracketing event time zero with the next sample.`)
  if (reason === "gap") throw new Error(`${side}[${index}] gap in ms is out of bounds.`)
  if (reason === "skew") throw new Error(`pair ${index} skewMs is out of bounds.`)
  if (side) throw new Error(`${side}[${index}].atMs is invalid (${reason}).`)
  throw new Error(`Invalid cadence (${reason}).`)
}

export function diagnoseCadence(input) {
  const { referenceMs, candidateMs, maxGapMs, maxSkewMs } = input ?? {}
  const failures = inputFailures(referenceMs, candidateMs, maxGapMs, maxSkewMs)
  if (failures.length) return report([], failures)
  if (referenceMs === candidateMs) failures.push({ reason: "shared-timestamps" })

  const pairs = []
  const count = Math.max(referenceMs.length, candidateMs.length)
  for (let index = 0; index < count; index++) {
    const row = {
      index,
      referenceMs: referenceMs[index] ?? null,
      candidateMs: candidateMs[index] ?? null
    }
    const issues = []
    inspectTime(referenceMs, "reference", index, maxGapMs, issues)
    inspectTime(candidateMs, "candidate", index, maxGapMs, issues)
    inspectSkew(row, maxSkewMs, issues)

    if (issues.length) failures.push({ ...row, issues })
    else pairs.push(row)
  }

  const referenceCount = referenceMs.length
  const candidateCount = candidateMs.length
  if (Math.min(referenceCount, candidateCount) < minFrames)
    failures.push({ reason: "too-few-frames", referenceCount, candidateCount })
  return report(pairs, failures)
}

function inputFailures(referenceMs, candidateMs, maxGapMs, maxSkewMs) {
  if (!within(maxGapMs, 1, maxGap)) return [{ reason: "invalid-max-gap", maxGapMs }]
  const failures = []
  if (!within(maxSkewMs, 0, Math.min(maxSkew, maxGapMs / 2)))
    failures.push({ reason: "invalid-max-skew", maxSkewMs })
  if (!Array.isArray(referenceMs)) failures.push({ reason: "invalid-reference" })
  if (!Array.isArray(candidateMs)) failures.push({ reason: "invalid-candidate" })
  return failures
}

function within(value, min, max) {
  return Number.isFinite(value) && value >= min && value <= max
}

function inspectTime(times, side, index, gap, issues) {
  if (!Object.hasOwn(times, index)) {
    issues.push({ side, reason: "missing-frame" })
    return
  }
  if (index >= maxFrames) issues.push({ side, reason: "excess-frame" })

  const time = times[index]
  if (!Number.isFinite(time)) {
    issues.push({ side, reason: "invalid-time" })
    return
  }
  if (!within(time, -gap, maxFrames * gap)) issues.push({ side, reason: "time-out-of-range" })

  const missesEvent = (index === 0 && time > 0) || (index === 1 && time < 0)
  if (missesEvent) issues.push({ side, reason: "event-not-bracketed" })

  inspectGap(times, side, index, gap, issues)
}

function inspectGap(times, side, index, gap, issues) {
  if (index === 0) return
  const previousMs = times[index - 1]
  if (!Number.isFinite(previousMs)) return
  const gapMs = times[index] - previousMs
  if (!within(gapMs, 1, gap)) issues.push({ side, reason: "gap", previousMs, gapMs })
}

function inspectSkew(row, limit, issues) {
  const comparable = Number.isFinite(row.referenceMs) && Number.isFinite(row.candidateMs)
  if (!comparable) return
  row.skewMs = Math.abs(row.referenceMs - row.candidateMs)
  if (row.skewMs > limit) issues.push({ reason: "skew" })
}

function report(pairs, failures) {
  const ok = failures.length === 0
  return {
    status: ok ? "aligned" : "inconclusive",
    pairs: ok ? pairs : [],
    firstFailure: failures[0] ?? null,
    failures
  }
}
