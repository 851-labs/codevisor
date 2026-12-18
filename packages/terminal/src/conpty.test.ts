import { describe, expect, it } from "vitest"

import { conptyOutput } from "./conpty.js"

describe("restoring a Windows terminal", () => {
  it("answers the initial cursor query before forwarding output to clients", () => {
    const sent: string[] = []
    const screen: string[] = []
    const receive = conptyOutput(
      { row: 5, column: 3 },
      (data) => sent.push(data),
      (data) => screen.push(data)
    )
    receive("\u001b[")
    receive("6nPS> ")
    receive("\u001b[6n")
    expect(sent).toEqual(["\u001b[5;3R"])
    expect(screen).toEqual(["PS> ", "\u001b[6n"])
  })

  it("preserves the first escape sequence if the console starts without a query", () => {
    const sent: string[] = []
    const screen: string[] = []
    const receive = conptyOutput(
      { row: 4, column: 1 },
      (data) => sent.push(data),
      (data) => screen.push(data)
    )
    receive("\u001b")
    receive("[?9001h")
    receive("Ready")
    expect(sent).toEqual([])
    expect(screen).toEqual(["\u001b[?9001h", "Ready"])
  })
})
