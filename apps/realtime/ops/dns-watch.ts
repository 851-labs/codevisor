export interface DnsAnswer {
  readonly at: number
  readonly addresses: ReadonlyArray<string>
  readonly error?: string
}

export interface DnsWatchSummary {
  readonly polls: number
  readonly emptyPolls: number
  readonly longestGapMs: number
}

export interface DnsWatch {
  readonly host: string
  readonly lookup: () => Promise<ReadonlyArray<string>>
  readonly log: (line: string) => void
  readonly now: () => number
  readonly sleep: (ms: number) => Promise<void>
  readonly running: () => boolean
  readonly intervalMs?: number
}

export const watchDns = async (watch: DnsWatch): Promise<DnsWatchSummary> => {
  let polls = 0
  let emptyPolls = 0
  let gapStart: number | undefined
  let longestGapMs = 0
  let last = ""
  while (watch.running()) {
    const at = watch.now()
    const answer = await watch.lookup().then(
      (addresses): DnsAnswer => ({ at, addresses }),
      (cause: unknown): DnsAnswer => ({ at, addresses: [], error: codeOf(cause) })
    )
    polls += 1
    const empty = answer.addresses.length === 0
    if (empty) {
      emptyPolls += 1
      gapStart ??= at
    } else if (gapStart !== undefined) {
      longestGapMs = Math.max(longestGapMs, at - gapStart)
      gapStart = undefined
    }
    const described = empty
      ? `NO RECORD (${answer.error ?? "empty"})`
      : answer.addresses.toSorted().join(" ")
    if (described !== last) {
      watch.log(`${new Date(at).toISOString()} ${watch.host}: ${described}`)
      last = described
    }
    await watch.sleep(watch.intervalMs ?? 250)
  }
  if (gapStart !== undefined) longestGapMs = Math.max(longestGapMs, watch.now() - gapStart)
  watch.log(
    `dns watch ${watch.host}: ${polls} polls, ${emptyPolls} with no record, longest gap ${longestGapMs} ms`
  )
  return { polls, emptyPolls, longestGapMs }
}

const codeOf = (cause: unknown): string => {
  const code: unknown = Reflect.get(Object(cause), "code")
  return typeof code === "string" ? code : String(cause)
}
