import type { NameserverAnswer } from "./dns-query.js"

export interface DnsWatchSummary {
  readonly polls: number
  readonly gapPolls: number
  readonly unansweredQueries: number
  readonly longestGapMs: number
}

export interface DnsWatch {
  readonly host: string
  readonly lookup: () => Promise<ReadonlyArray<NameserverAnswer>>
  readonly log: (line: string) => void
  readonly now: () => number
  readonly sleep: (ms: number) => Promise<void>
  readonly running: () => boolean
  readonly intervalMs?: number
}

export const watchDns = async (watch: DnsWatch): Promise<DnsWatchSummary> => {
  let polls = 0
  let gapPolls = 0
  let unansweredQueries = 0
  let gapStart: number | undefined
  let longestGapMs = 0
  let last = ""
  while (watch.running()) {
    const at = watch.now()
    const answers = await watch.lookup().catch(() => [])
    polls += 1
    const answered = answers.filter((answer) => answer.outcome !== "unanswered")
    unansweredQueries += answers.length - answered.length
    const withoutRecord = answered.filter((answer) => answer.outcome !== "records")
    if (withoutRecord.length > 0) {
      gapPolls += 1
      gapStart ??= at
    } else if (answered.length > 0 && gapStart !== undefined) {
      longestGapMs = Math.max(longestGapMs, at - gapStart)
      gapStart = undefined
    }
    const described = describe(answers)
    if (described !== last) {
      watch.log(`${new Date(at).toISOString()} ${watch.host}: ${described}`)
      last = described
    }
    await watch.sleep(watch.intervalMs ?? 250)
  }
  if (gapStart !== undefined) longestGapMs = Math.max(longestGapMs, watch.now() - gapStart)
  watch.log(
    `dns watch ${watch.host}: ${polls} polls, ${gapPolls} with a nameserver answering without the record, longest gap ${longestGapMs} ms; ${unansweredQueries} nameserver queries unanswered (not counted as gaps)`
  )
  return { polls, gapPolls, unansweredQueries, longestGapMs }
}

const describe = (answers: ReadonlyArray<NameserverAnswer>): string => {
  if (answers.length === 0) return "no nameserver reached"
  const addresses = [...new Set(answers.flatMap((answer) => answer.addresses))].toSorted()
  const lacking = answers.filter(
    (answer) => answer.outcome === "nxdomain" || answer.outcome === "empty"
  )
  const unanswered = answers.filter((answer) => answer.outcome === "unanswered")
  const parts = [
    lacking.length > 0
      ? `NO RECORD on ${lacking.map((answer) => `${answer.server} (${answer.outcome})`).join(", ")}`
      : addresses.join(" "),
    ...(unanswered.length > 0
      ? [`unanswered: ${unanswered.map((answer) => answer.server).join(", ")}`]
      : [])
  ]
  return parts.join("; ")
}
