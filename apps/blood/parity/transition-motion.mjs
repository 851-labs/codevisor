const minPercentOfPeak = 10

export function summarizeMotion(region) {
  const { intervals, issues, motion } = region
  const reference = activeIntervals(region, "reference")
  const candidate = activeIntervals(region, "candidate")
  const referenceOnsetMs = reference[0]?.endMs ?? null
  const candidateOnsetMs = candidate[0]?.endMs ?? null
  const bothActive = reference.length > 0 && candidate.length > 0
  const onsetErrorMs = bothActive ? Math.abs(referenceOnsetMs - candidateOnsetMs) : null
  const activeOverlap = overlap(reference, candidate)
  const relativeError = relativeRateError(intervals)
  region.summary = {
    referenceOnsetMs,
    candidateOnsetMs,
    onsetErrorMs,
    activeOverlap,
    relativeError
  }

  if (onsetErrorMs !== null && onsetErrorMs > motion.maxOnsetMs)
    issues.push(`onset error ${onsetErrorMs} ms > ${motion.maxOnsetMs} ms`)
  if (activeOverlap !== null && activeOverlap < motion.minOverlap)
    issues.push(`active overlap ${activeOverlap} < ${motion.minOverlap}`)
  if (relativeError !== null && relativeError > motion.maxRelativeError)
    issues.push(`relative motion error ${relativeError} > ${motion.maxRelativeError}`)
}

function activeIntervals({ intervals, issues, motion }, side) {
  const samples = intervals.map((interval) => interval[side])
  const active = samples.filter((sample) => sample.active)
  const issue = activityIssue(motion.expected, samples, active)
  if (issue) issues.push(`${side} ${issue}`)
  return active
}

function activityIssue(expected, samples, active) {
  if (!expected) return active.length ? "moved in a stationary region" : null

  const peak = Math.max(...samples.map(fullMovement))
  if (peak === 0) return "is frozen"
  if (active.length < 2) return "needs two active intervals"

  const minimum = (peak * minPercentOfPeak) / 100
  const meaningful = active.filter((sample) => movement(sample) >= minimum)
  if (meaningful.length < 2)
    return `needs two active intervals with at least ${minPercentOfPeak}% of peak movement each`
  return null
}

function fullMovement({ startMs, endMs, rate }) {
  return endMs > 0 ? rate * (endMs - startMs) : 0
}

function movement(sample) {
  return sample.rate * postEventMs(sample)
}

function postEventMs({ startMs, endMs }) {
  return Math.max(0, endMs - Math.max(0, startMs))
}

function relativeRateError(intervals) {
  let error = 0
  let total = 0
  for (const { reference, candidate, rateError } of intervals) {
    const reviewedMs = postEventMs(reference)
    error += rateError * reviewedMs
    total += (reference.rate + candidate.rate) * reviewedMs
  }
  if (total === 0) return null
  return error / total
}

function duration(intervals) {
  return intervals.reduce((sum, sample) => sum + postEventMs(sample), 0)
}

function overlap(reference, candidate) {
  let intersection = 0
  let i = 0
  let j = 0
  while (i < reference.length && j < candidate.length) {
    const start = Math.max(0, reference[i].startMs, candidate[j].startMs)
    const end = Math.min(reference[i].endMs, candidate[j].endMs)
    intersection += Math.max(0, end - start)
    if (reference[i].endMs <= candidate[j].endMs) i++
    else j++
  }
  const union = duration(reference) + duration(candidate) - intersection
  if (!union) return null
  return intersection / union
}
