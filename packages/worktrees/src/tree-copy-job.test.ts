import { describe, expect, it } from "vitest"

import { copyJobArguments, copyJobFrom, type CopyJob } from "./tree-copy-job.js"

const jobs: ReadonlyArray<CopyJob> = [
  { kind: "measure", source: "/from here" },
  { kind: "copy", source: "/from here", destination: "/Volumes/My Disk/codevisor" },
  { kind: "copy", source: "/from", destination: "/to", trustBefore: 1_700_000_000_123.5 }
]

describe("copy jobs", () => {
  it.each(jobs)("reach the copying process unchanged: %j", (job) => {
    expect(copyJobFrom(copyJobArguments(job))).toEqual(job)
  })

  it.each([[[]], [["copy", "/from"]], [["delete", "/from", "/to"]]])("refuse %j", (args) => {
    expect(() => copyJobFrom(args)).toThrow("Expected:")
  })
})
