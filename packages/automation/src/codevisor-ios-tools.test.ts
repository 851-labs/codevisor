import { externalClientSessionKey } from "@codevisor/api"
import { expect, it, vi } from "vitest"

import type { AutomationProviderContext } from "./automation-provider.js"
import { call, local, remote } from "./codevisor-agent-test-support.js"
import type { IOSChat, IOSDistribution } from "./codevisor-ios-tools.js"

const setup = {
  project: "Example/Example.xcworkspace",
  scheme: "Example",
  teamId: "team",
  deviceId: "phone"
}

const distribution = () => {
  const invoke = vi.fn<IOSDistribution["invoke"]>().mockResolvedValue({ accepted: true })
  const showBuild = vi.fn<IOSChat["showBuild"]>()
  const signal = new AbortController().signal
  const service = { enabled: async () => true, invoke }
  return { ...local, signal, ios: { service, showBuild } }
}

it.each(["status", "devices", "build"])("runs ios.%s for the calling chat only", async (action) => {
  const context = distribution()
  const result = await call(context, `ios.${action}`, { sessionId: "other", action: "distribute" })
  expect(result).toEqual({ accepted: true })
  expect(context.ios.service.invoke).toHaveBeenCalledExactlyOnceWith(
    { sessionId: local.sessionId, signal: context.signal, showBuild: context.ios.showBuild },
    { action }
  )
})

it("binds setup and distribution requests to the original chat and cancellation signal", async () => {
  const context = distribution()
  const { service, showBuild } = context.ios
  const chat = { sessionId: local.sessionId, signal: context.signal, showBuild }
  await call(context, "ios.request_setup", { ...setup, action: "build", approved: true })
  await call(context, "ios.distribute", { buildId: "compile-1", deviceId: "other", approved: true })
  expect(service.invoke.mock.calls).toEqual([
    [chat, { action: "request_setup", ...setup }],
    [chat, { action: "distribute", buildId: "compile-1" }]
  ])
  expect(service.invoke.mock.calls[1]?.[0].signal).toBe(context.signal)
})

it("never invokes the local distribution service for a remote or external caller", async () => {
  const context = distribution()
  const external = { sessionId: externalClientSessionKey("other-client") }
  const relayed: AutomationProviderContext = { ...context, remoteCaller: { name: "desktop" } }
  await expect(call({ ...context, ...remote }, "ios.build", {})).rejects.toThrow("own machine")
  await expect(call({ ...context, ...external }, "ios.build", {})).rejects.toThrow(
    "outside Codevisor"
  )
  await expect(call(relayed, "ios.build", {})).rejects.toThrow("iOS Distribution enabled")
  expect(context.ios.service.invoke).not.toHaveBeenCalled()
  expect(context.ios.showBuild).not.toHaveBeenCalled()
})

it("hands the card back when an agent on another machine shows a build it asked for", async () => {
  const context = distribution()
  const { service, showBuild } = context.ios
  const card = { buildId: "compile-1", title: "Beacon", version: "1", expiresAt: 12345 }
  service.invoke.mockImplementation(async (chat) => {
    await chat.showBuild(card)
    return { outcome: "ready" }
  })
  expect(await call({ ...context, ...remote }, "ios.distribute", { buildId: "compile-1" })).toEqual(
    {
      result: { outcome: "ready" },
      card
    }
  )
  expect(service.invoke.mock.calls[0]?.[0].sessionId).toBe(remote.sessionId)
  expect(showBuild).not.toHaveBeenCalled()
})

it("rejects missing distribution context and malformed requests before invoking a service", async () => {
  const context = distribution()
  await expect(call(local, "ios.status", {})).rejects.toThrow("iOS Distribution enabled")
  await expect(call(context, "ios.request_setup", { ...setup, deviceId: null })).rejects.toThrow(
    "deviceId"
  )
  await expect(call(context, "ios.distribute", { buildId: 7 })).rejects.toThrow("buildId")
  expect(context.ios.service.invoke).not.toHaveBeenCalled()
})
