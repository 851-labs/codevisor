import { describe, expect, it } from "vitest"

import { knownErrorName, knownWords } from "./known-words.js"

describe("knownWords", () => {
  it.each([
    ["connect ECONNREFUSED 192.168.7.42:443", "ECONNREFUSED"],
    [
      "API Error: 529 overloaded_error: Merger with Norrland Bank",
      "overloaded_error, overloaded, HTTP 529"
    ],
    ["codex exited with code 137 in /home/maren/plan", "exit 137"],
    ["The stream timed out while writing 'Tell nobody'", "timed out"],
    ["Maren Lindqvist's plan for the board", "other"],
    ["", "other"]
  ])("keeps only our own words of %j", (said, expected) => {
    expect(knownWords(said)).toBe(expected)
  })
})

describe("knownErrorName", () => {
  it("keeps the names of our own errors and no other", () => {
    expect(knownErrorName("HarnessTurnError")).toBe("HarnessTurnError")
    expect(knownErrorName("MarenLindqvistError")).toBe("Error")
  })
})
