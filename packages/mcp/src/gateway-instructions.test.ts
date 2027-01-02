import { describe, expect, it } from "vitest"

import { gatewayInstructions } from "./gateway-descriptions.js"

describe("gatewayInstructions", () => {
  it("tells only an agent in a sandbox not to leave long work detached", () => {
    const inSandbox = { CODEVISOR_SANDBOX: "1" }
    expect(gatewayInstructions([], {})).toBeUndefined()
    expect(gatewayInstructions(["github:github"], {})).not.toContain("detached")
    expect(gatewayInstructions([], inSandbox)).toContain("never detached")
    expect(gatewayInstructions(["github:github"], inSandbox)).toMatch(
      /never detached[^]*Enabled plugin skills\ngithub:github/
    )
  })
})
