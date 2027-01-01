import { expect, it } from "vitest"

import { makeOpenCodeVersionProbe, parseOpenCodeMajorVersion } from "./version.js"

it("reads both OpenCode version formats", () => {
  expect(parseOpenCodeMajorVersion("opencode v2.0.24\n")).toBe(2)
  expect(parseOpenCodeMajorVersion("1.18.34\n")).toBe(1)
  expect(parseOpenCodeMajorVersion("opencode (dev)\n")).toBeUndefined()
})

it("asks a binary for its version once, and again after it changes", async () => {
  let identity = "a"
  let output = "1.18.34\n"
  const runs: string[] = []
  const probe = makeOpenCodeVersionProbe({
    run: async (command) => {
      runs.push(command)
      if (command === "/missing") throw new Error("ENOENT")
      return output
    },
    identity: (command) => (command === "/missing" ? undefined : identity)
  })
  expect([await probe("/bin/opencode"), await probe("/bin/opencode")]).toEqual([1, 1])
  expect(runs).toEqual(["/bin/opencode"])
  identity = "b"
  output = "opencode v2.0.24\n"
  expect(await probe("/bin/opencode")).toBe(2)
  expect([await probe("/missing"), await probe("/missing")]).toEqual([undefined, undefined])
  expect(runs).toEqual(["/bin/opencode", "/bin/opencode", "/missing", "/missing"])
})

const tooSlow = () => Object.assign(new Error("timed out"), { killed: true })

it("asks again when OpenCode was too slow to say its version", async () => {
  const answers = [Promise.reject(tooSlow()), Promise.resolve("1.18.34\n")]
  const probe = makeOpenCodeVersionProbe({ run: () => answers.shift()!, identity: () => "a" })

  expect([await probe("/bin/opencode"), await probe("/bin/opencode")]).toEqual([1, 1])
})

it("never takes OpenCode for an older one because it stays slow, and remembers nothing then", async () => {
  let isSlow = true
  const probe = makeOpenCodeVersionProbe({
    run: async () => {
      if (isSlow) throw tooSlow()
      return "1.18.34\n"
    },
    identity: () => "a"
  })
  expect(await probe("/bin/opencode")).toBe(2)

  isSlow = false
  expect(await probe("/bin/opencode")).toBe(1)
})
