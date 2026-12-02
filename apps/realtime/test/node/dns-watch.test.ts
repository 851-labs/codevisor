import { describe, expect, it } from "vitest"

import { watchDns } from "../../ops/dns-watch.js"

const watched = async (answers: ReadonlyArray<ReadonlyArray<string> | Error>) => {
  let clock = 0
  let index = 0
  const lines: string[] = []
  const summary = await watchDns({
    host: "cutover-test.codevisor.dev",
    lookup: async () => {
      const answer = answers[index]!
      index += 1
      if (answer instanceof Error) throw Object.assign(answer, { code: "ENOTFOUND" })
      return answer
    },
    log: (line) => lines.push(line),
    now: () => clock,
    sleep: async (ms) => void (clock += ms),
    running: () => index < answers.length
  })
  return { summary, lines }
}

describe("watching the host's authoritative DNS", () => {
  it("measures every moment the host had no record, from the first empty answer to the next real one", async () => {
    const { summary, lines } = await watched([
      ["104.21.9.202"],
      ["104.21.9.202"],
      new Error("no record"),
      [],
      ["172.67.189.143"]
    ])

    expect(summary).toEqual({ polls: 5, emptyPolls: 2, longestGapMs: 500 })
    expect(lines.slice(0, -1).map((line) => line.split(" ").slice(1).join(" "))).toEqual([
      "cutover-test.codevisor.dev: 104.21.9.202",
      "cutover-test.codevisor.dev: NO RECORD (ENOTFOUND)",
      "cutover-test.codevisor.dev: NO RECORD (empty)",
      "cutover-test.codevisor.dev: 172.67.189.143"
    ])
  })

  it("reports no gap when the host always answered", async () => {
    const { summary } = await watched([["104.21.9.202"], ["172.67.189.143"]])
    expect(summary.longestGapMs).toBe(0)
  })
})
