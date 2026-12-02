import { describe, expect, it } from "vitest"

import type { NameserverAnswer, NameserverOutcome } from "../../ops/dns-query.js"
import { watchDns } from "../../ops/dns-watch.js"

const answer = (server: string, outcome: NameserverOutcome): NameserverAnswer => ({
  server,
  outcome,
  addresses: outcome === "records" ? ["104.21.9.202"] : []
})

const both = (desiree: NameserverOutcome, ricardo: NameserverOutcome): NameserverAnswer[] => [
  answer("desiree", desiree),
  answer("ricardo", ricardo)
]

const watched = async (polls: ReadonlyArray<ReadonlyArray<NameserverAnswer>>) => {
  let clock = 0
  let index = 0
  const lines: string[] = []
  const summary = await watchDns({
    host: "cloud.codevisor.dev",
    lookup: async () => polls[index++]!,
    log: (line) => lines.push(line),
    now: () => clock,
    sleep: async (ms) => void (clock += ms),
    running: () => index < polls.length
  })
  return { summary, lines }
}

describe("watching the host's authoritative DNS", () => {
  it("counts a nameserver that doesn't answer separately, never as a gap", async () => {
    const { summary, lines } = await watched([
      both("records", "records"),
      both("unanswered", "records"),
      both("unanswered", "unanswered"),
      both("records", "records")
    ])

    expect(summary).toEqual({ polls: 4, gapPolls: 0, unansweredQueries: 3, longestGapMs: 0 })
    expect(lines.at(1)).toContain("104.21.9.202; unanswered: desiree")
    expect(lines.at(-1)).toContain("0 with a nameserver answering without the record")
  })

  it("measures a gap from the first answer without the record to the next answer with it", async () => {
    const { summary, lines } = await watched([
      both("records", "records"),
      both("nxdomain", "records"),
      both("unanswered", "empty"),
      both("records", "records")
    ])

    expect(summary).toEqual({ polls: 4, gapPolls: 2, unansweredQueries: 1, longestGapMs: 500 })
    expect(lines.at(1)).toContain("NO RECORD on desiree (nxdomain)")
  })
})
