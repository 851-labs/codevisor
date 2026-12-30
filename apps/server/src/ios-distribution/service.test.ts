import { execFile } from "node:child_process"
import { copyFile, mkdir, mkdtemp, open, rm, symlink, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { promisify } from "node:util"

import { remoteSessionKey } from "@codevisor/api"
import type { IOSChat } from "@codevisor/automation"
import { afterEach, expect, it, onTestFinished, vi } from "vitest"

import { stringField } from "../unknown-values.js"
import { makeBuildAudience } from "./build-audience.js"
import { makeIOSService } from "./service.js"
import { validateExport, verifyPackage } from "./verify-package.js"
import { checkedProject } from "./xcode.js"

const phone = { name: "Test Phone", deviceId: "known", udid: "private-udid", available: false }
const target = { project: "App.xcodeproj", scheme: "App", teamId: "A123456789" }
const setup = { action: "request_setup" as const, ...target, deviceId: phone.deviceId }
const metadata = { title: "Test", version: "42", bundleId: "org.example.test" }
const workspace = async () => {
  const root = await mkdtemp(join(tmpdir(), "ios-service-"))
  onTestFinished(() => rm(root, { recursive: true, force: true }))
  await mkdir(join(root, target.project))
  return root
}

afterEach(() => vi.useRealTimers())

it.runIf(process.platform === "darwin")(
  "evaluates the signing requirement and rejects a valid signature outside the approved team",
  async () => {
    const root = await workspace()
    const payload = join(root, "Payload")
    const app = join(payload, "Other.app")
    const archive = join(root, "Other.ipa")
    const run = promisify(execFile)
    await mkdir(app, { recursive: true })
    await copyFile("/usr/bin/true", join(app, "Other"))
    await writeFile(
      join(app, "Info.plist"),
      `<plist version="1.0"><dict>
        <key>CFBundleExecutable</key><string>Other</string>
        <key>CFBundleIdentifier</key><string>org.example.other</string>
        <key>CFBundlePackageType</key><string>APPL</string>
      </dict></plist>`
    )
    await run("/usr/bin/codesign", ["--force", "--sign", "-", app])
    await run("/usr/bin/ditto", ["-c", "-k", "--keepParent", payload, archive])
    const requirementMismatch = 3
    await expect(verifyPackage(root, archive, { ...target, root, phone })).rejects.toMatchObject({
      code: requirementMismatch
    })
  }
)

it("rejects project symlinks outside the checkout and option-like schemes", async () => {
  const root = await workspace()
  const other = await workspace()
  await symlink(join(other, target.project), join(root, "Escape.xcodeproj"))
  await expect(checkedProject(root, "Escape.xcodeproj", target.scheme)).rejects.toThrow("checkout")
  await expect(checkedProject(root, target.project, "-exportArchive")).rejects.toThrow("scheme")
})

it("posts one nonblocking card and uploads only for a download from the originating chat", async () => {
  const root = (await checkedProject(await workspace(), target.project, target.scheme)).root
  const directory = join(root, "export")
  await mkdir(directory)
  const path = join(directory, "App.ipa")
  await writeFile(path, "PK")
  vi.useFakeTimers({ toFake: ["Date", "setTimeout"] })
  const download = {
    url: "https://private.example/ios-install/secret/install",
    expiresAt: Date.now() + 5000
  }
  const showBuild = vi.fn<IOSChat["showBuild"]>().mockResolvedValue(undefined)
  const chat = { sessionId: "chat", showBuild }
  const upload = vi.fn(async () => download)
  let enabled = true
  const service = makeIOSService({
    machineId: "studio",
    canShow: makeBuildAudience("studio", async () => ({})),
    enabled: async () => enabled,
    workspace: async () => root,
    phones: async () => [phone],
    signing: async () => ({ xcode: true, teamIds: [target.teamId] }),
    archive: async () => ({
      file: await open(path, "r"),
      size: 2,
      ...metadata,
      marketingVersion: "1.3",
      iconPNGBase64: "iVBORw=="
    }),
    cloud: () => ({ check: async () => undefined, upload })
  })
  await expect(service.invoke(chat, { action: "build" })).rejects.toThrow("setup")
  expect(JSON.stringify(await service.invoke(chat, setup))).not.toContain(phone.udid)
  const result = await service.invoke(chat, { action: "build" })
  const buildId = stringField(result, "buildId")!
  const distribute = { action: "distribute" as const, buildId }
  await expect(service.invoke({ ...chat, sessionId: "elsewhere" }, distribute)).rejects.toThrow(
    "unavailable"
  )
  await expect(service.download("chat", buildId)).rejects.toThrow("unavailable")
  expect(showBuild).not.toHaveBeenCalled()
  const sent = await service.invoke(chat, distribute)
  await service.invoke(chat, distribute)
  expect(showBuild).toHaveBeenCalledExactlyOnceWith({
    buildId,
    title: "Test",
    version: "42",
    marketingVersion: "1.3",
    iconPNGBase64: "iVBORw==",
    expiresAt: Date.now() + 30 * 60_000,
    sessionId: "chat",
    machineId: "studio"
  })
  expect(sent).toMatchObject({ outcome: "ready" })
  expect(JSON.stringify(sent)).not.toContain("secret")
  await expect(service.installation("elsewhere", buildId)).rejects.toThrow("unavailable")
  await expect(service.download("elsewhere", buildId)).rejects.toThrow("unavailable")
  expect(await service.installation("chat", buildId)).toEqual({})
  enabled = false
  await expect(service.download("chat", buildId)).rejects.toThrow("off")
  expect(upload).not.toHaveBeenCalled()
  enabled = true
  upload.mockRejectedValueOnce(new Error("offline"))
  await expect(service.download("chat", buildId)).rejects.toThrow("offline")
  const tap = () => service.download("chat", buildId)
  const [first, second] = await Promise.all([tap(), tap()])
  expect(first).toEqual({ url: download.url })
  expect(second).toEqual(first)
  expect(await tap()).toEqual(first)
  expect(upload).toHaveBeenCalledTimes(2)
  expect(await service.installation("chat", buildId)).toEqual({ url: download.url })
  enabled = false
  await expect(service.installation("chat", buildId)).rejects.toThrow("off")
  enabled = true
  vi.setSystemTime(download.expiresAt)
  await expect(service.installation("chat", buildId)).rejects.toThrow("expired")
})

it("shows an agent's build in the chats that started it, on this Mac or another, and nowhere else", async () => {
  const root = (await checkedProject(await workspace(), target.project, target.scheme)).root
  const path = join(root, "App.ipa")
  await writeFile(path, "PK")
  const agents: Record<string, Awaited<ReturnType<Parameters<typeof makeBuildAudience>[1]>>> = {
    helper: { createdByAgentId: "agent", createdByAgentMachineId: "studio" },
    agent: { createdByAgentId: "bot", createdByAgentMachineId: "studio" },
    bot: {},
    away: { createdByAgentId: "bot", createdByAgentMachineId: "laptop" },
    detached: { createdByAgentId: "bot", createdByAgentMachineId: "studio", isDetached: true }
  }
  const service = makeIOSService({
    machineId: "studio",
    canShow: makeBuildAudience("studio", async (id) => agents[id] ?? {}),
    enabled: async () => true,
    workspace: async () => root,
    phones: async () => [phone],
    signing: async () => ({ xcode: true, teamIds: [target.teamId] }),
    archive: async () => ({ file: await open(path, "r"), size: 2, ...metadata }),
    cloud: () => ({ check: async () => undefined, upload: vi.fn() })
  })
  const buildIn = async (sessionId: string) => {
    const chat = { sessionId, showBuild: vi.fn<IOSChat["showBuild"]>() }
    await service.invoke(chat, setup)
    return stringField(await service.invoke(chat, { action: "build" }), "buildId")!
  }
  const cardsIn = async (sessionId: string, buildId: string) => {
    const showBuild = vi.fn<IOSChat["showBuild"]>().mockResolvedValue(undefined)
    await service.invoke({ sessionId, showBuild }, { action: "distribute", buildId })
    return showBuild.mock.calls.map(([card]) => [card.sessionId, card.machineId])
  }

  const nested = await buildIn("helper")
  expect(await cardsIn("bot", nested)).toEqual([["helper", "studio"]])
  expect(await cardsIn("bot", nested)).toEqual([])
  expect(await cardsIn("helper", nested)).toEqual([["helper", "studio"]])
  await expect(cardsIn("stranger", nested)).rejects.toThrow("unavailable")
  await expect(cardsIn(remoteSessionKey("laptop", "bot"), nested)).rejects.toThrow("unavailable")

  const away = await buildIn("away")
  expect(await cardsIn(remoteSessionKey("laptop", "bot"), away)).toEqual([["away", "studio"]])
  await expect(cardsIn("bot", away)).rejects.toThrow("unavailable")

  await expect(cardsIn("bot", await buildIn("detached"))).rejects.toThrow("unavailable")
})

it("checks the exported device list, entitlements, team, app and profile validity", () => {
  const signed = {
    info: { CFBundleName: "Test", CFBundleVersion: "42", CFBundleIdentifier: "org.example.test" },
    devices: [phone.udid],
    expiration: Date.now() + 60_000,
    entitlements: {
      "get-task-allow": false,
      "application-identifier": "PREFIX.org.example.test",
      "com.apple.developer.team-identifier": target.teamId
    }
  }
  const approved = { ...target, root: "/app", phone }
  expect(validateExport(signed, approved)).toEqual(metadata)
  const versioned = { ...signed.info, CFBundleShortVersionString: "1.3" }
  expect(validateExport({ ...signed, info: versioned }, approved)).toEqual({
    ...metadata,
    marketingVersion: "1.3"
  })
  expect(() => validateExport({ ...signed, devices: ["other"] }, approved)).toThrow("Register")
  expect(() => validateExport({ ...signed, expiration: 0 }, approved)).toThrow("expired")
  expect(() => validateExport(signed, { ...approved, teamId: "OTHER" })).toThrow("team")
  expect(() =>
    validateExport(
      { ...signed, entitlements: { ...signed.entitlements, "get-task-allow": true } },
      approved
    )
  ).toThrow("distribution")
  expect(() =>
    validateExport(
      { ...signed, info: { ...signed.info, CFBundleIdentifier: "org.example.other" } },
      approved
    )
  ).toThrow("match")
})
