import { expect, it } from "vitest"

import { buildWork, totalSwiftCompiles } from "./xcode-build-log.ts"

const log = String.raw`SwiftCompile normal arm64 (in target 'CodevisorNet' from project 'CodevisorKit')
SwiftCompile normal arm64 Compiling\ Tunnel.swift,\ Relay.swift /src/Net/Tunnel.swift /src/Net/Relay.swift (in target 'CodevisorNet' from project 'CodevisorKit')
SwiftCompile normal arm64 /src/Net/Tunnel.swift (in target 'CodevisorNet' from project 'CodevisorKit')
    cd /src
SwiftCompile normal arm64 /src/Net/Relay.swift (in target 'CodevisorNet' from project 'CodevisorKit')
SwiftCompile normal arm64 /src/UI/My\ View.swift (in target 'CodevisorUI' from project 'CodevisorKit')
SwiftCompile normal arm64 /src/Net/Tunnel.swift (in target 'CodevisorNet' from project 'CodevisorKit')
SwiftDriverJobDiscovery normal arm64 Compiling Tunnel.swift (in target 'CodevisorNet' from project 'CodevisorKit')
PhaseScriptExecution Embed\ Chromium /build/Script-CEF.sh (in target 'Codevisor' from project 'Codevisor')
Ld /build/Debug/Codevisor.app/Contents/MacOS/Codevisor normal (in target 'Codevisor' from project 'Codevisor')
`

it("counts each Swift file compiled once per target and lists links and script phases", () => {
  const work = buildWork(log)

  expect([...work.swiftCompiles]).toEqual([
    ["CodevisorNet", 2],
    ["CodevisorUI", 1]
  ])
  expect(totalSwiftCompiles(work)).toBe(3)
  expect(work.links).toEqual(["Codevisor: /build/Debug/Codevisor.app/Contents/MacOS/Codevisor"])
  expect(work.scripts).toEqual(["Codevisor: Embed Chromium"])
})

it("finds no work in a build that was already up to date", () => {
  const work = buildWork("note: Building targets in dependency order\n** BUILD SUCCEEDED **\n")

  expect(totalSwiftCompiles(work)).toBe(0)
  expect(work.links).toEqual([])
  expect(work.scripts).toEqual([])
})
