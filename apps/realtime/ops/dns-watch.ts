import { Resolver } from "node:dns/promises"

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

export const authoritativeLookup = async (
  host: string,
  zone: string
): Promise<() => Promise<ReadonlyArray<string>>> => {
  const system = new Resolver()
  const nameservers = await system.resolveNs(zone)
  const addresses = (await Promise.all(nameservers.map((name) => system.resolve4(name)))).flat()
  const resolver = new Resolver({ timeout: 1_000, tries: 1 })
  resolver.setServers(addresses)
  return async () => {
    const answers = await Promise.allSettled([resolver.resolve4(host), resolver.resolve6(host)])
    const found = answers.flatMap((answer) => (answer.status === "fulfilled" ? answer.value : []))
    if (found.length > 0) return found
    const failure = answers.find((answer) => answer.status === "rejected")
    if (failure?.status === "rejected") throw failure.reason
    return []
  }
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
