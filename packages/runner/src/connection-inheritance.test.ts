import { describe, expect, it } from "vitest"

import { closesOnExec, ensureNotInheritable } from "./connection-inheritance.js"

const fdinfo = (flags: string): string => `pos:\t0\nflags:\t${flags}\nmnt_id:\t9\nino:\t1288916\n`

describe("the runner's connection to the server", () => {
  it("is recognised as closing when the runner starts another program", () => {
    expect(closesOnExec(fdinfo("02000002"))).toBe(true)
    expect(closesOnExec(fdinfo("02"))).toBe(false)
    expect(closesOnExec("")).toBe(false)
  })

  it("stops the runner on Linux when the processes it starts would inherit it", () => {
    expect(() => ensureNotInheritable(3, "linux", () => fdinfo("02"))).toThrow("could be inherited")
    expect(() => ensureNotInheritable(3, "linux", () => fdinfo("02004002"))).not.toThrow()
    expect(() => ensureNotInheritable(3, "darwin", () => fdinfo("02"))).not.toThrow()
  })
})
