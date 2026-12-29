import { randomUUID } from "node:crypto"

import type { IOSChat, IOSDistribution, IOSRequest } from "@codevisor/automation"

import { HttpFailure } from "../server-context.js"
import type { delivery, Download } from "./delivery.js"
import type { SignedPackage } from "./verify-package.js"
import {
  checkedProject,
  type archiveApp,
  type phones,
  type signingStatus,
  type Target
} from "./xcode.js"

interface Dependencies {
  readonly enabled: () => Promise<boolean>
  readonly workspace: (sessionId: string) => Promise<string>
  readonly signing: typeof signingStatus
  readonly phones: typeof phones
  readonly archive: typeof archiveApp
  readonly cloud: () => ReturnType<typeof delivery>
}

interface Build {
  readonly sessionId: string
  readonly app: SignedPackage
  readonly device: string
  readonly teamId: string
  state: { kind: "built" | "uploading" | "failed" } | { kind: "ready"; download: Download }
}

export interface IOSService extends IOSDistribution {
  readonly installation: (sessionId: string, buildId: string) => Promise<{ url?: string }>
}

const keepBuildFor = 30 * 60_000
const maxBuilds = 8

export const makeIOSService = (deps: Dependencies): IOSService => {
  const targets = new Map<string, Target>()
  const builds = new Map<string, Build>()
  const busy = new Set<string>()

  const requireEnabled = async () => {
    if (!(await deps.enabled())) throw new HttpFailure(404, "iOS Distribution is off on this Mac.")
  }

  const setup = async (
    chat: IOSChat,
    request: Extract<IOSRequest, { action: "request_setup" }>
  ) => {
    const root = await deps.workspace(chat.sessionId)
    const project = await checkedProject(root, request.project, request.scheme)
    const { teamId, scheme } = request
    const { teamIds, xcode } = await deps.signing()
    if (!xcode || !teamIds.includes(teamId))
      throw new Error("Set up this Apple Developer team in Xcode on the Mac.")
    const phone = (await deps.phones()).find((device) => device.deviceId === request.deviceId)
    if (!phone) throw new Error("Pair the iPhone with Xcode on this Mac, then check devices again.")
    const registration = phone.available
      ? "Xcode may register this iPhone on the team and use a device slot."
      : "The phone is offline and must already be registered on this team."
    const approved = await chat.approve({
      id: "ios_setup",
      header: "Set up iOS builds",
      question: `Allow this chat to run build scripts and sign ${scheme} in ${project.project} for ${phone.name} with team ${teamId}? ${registration}`,
      options: [{ label: "Allow builds" }, { label: "Cancel" }],
      allowsOther: false,
      isApproval: true
    })
    if (!approved) return { outcome: "cancelled" }
    await requireEnabled()
    const target = { ...project, scheme, teamId, phone }
    targets.set(chat.sessionId, target)
    return { outcome: "ready", target: publicTarget(target) }
  }

  const build = async (chat: IOSChat) => {
    const { sessionId } = chat
    const target = targets.get(sessionId)
    if (!target || target.root !== (await deps.workspace(sessionId)))
      throw new Error("Run ios.request_setup for this checkout first.")
    if ([...builds.values()].filter((item) => item.state.kind !== "ready").length >= maxBuilds)
      throw new Error("Too many recent builds. Wait for older builds to expire.")
    const current = (await deps.phones()).find(
      (device) => device.deviceId === target.phone.deviceId
    )
    const phone = {
      ...target.phone,
      available: target.phone.available && current?.available === true
    }
    await requireEnabled()
    const app = await deps.archive({ ...target, phone }, chat.signal)
    const buildId = randomUUID()
    builds.set(buildId, {
      app,
      sessionId,
      teamId: target.teamId,
      device: phone.name,
      state: { kind: "built" }
    })
    setTimeout(() => {
      builds.delete(buildId)
      void discard(app)
    }, keepBuildFor).unref()
    const { title, bundleId, version, size } = app
    return { buildId, title, bundleId, version, size, device: phone.name }
  }

  const ownedBuild = (sessionId: string, id: string) => {
    const item = builds.get(id)
    if (!item || item.sessionId.toLowerCase() !== sessionId.toLowerCase())
      throw new HttpFailure(404, "This build is unavailable or expired. Ask for a new build.")
    return item
  }

  const distribute = async (chat: IOSChat, buildId: string) => {
    const item = ownedBuild(chat.sessionId, buildId)
    if (item.state.kind === "ready") return ready(item.state.download)
    const cloud = deps.cloud()
    await cloud.check()
    const { title, bundleId, version } = item.app
    const approved = await chat.approve({
      id: buildId,
      presentation: "iosInstall",
      header: title + " · Build " + version,
      question: `Upload ${bundleId} signed by ${item.teamId} to Codevisor Cloud for ${item.device}? Anyone with the private link can download the package for 15 minutes. Only provisioned devices can install it.`,
      options: [{ label: "Prepare download" }, { label: "Cancel" }],
      allowsOther: false,
      isApproval: true
    })
    if (!approved) return { outcome: "cancelled" }
    await requireEnabled()
    ownedBuild(chat.sessionId, buildId)
    item.state = { kind: "uploading" }
    try {
      const download = await cloud.upload(item.app, deps.enabled, chat.signal)
      item.state = { kind: "ready", download }
      await discard(item.app)
      return ready(download)
    } catch (error) {
      item.state = { kind: "failed" }
      throw error
    }
  }

  const invoke = async (chat: IOSChat, request: IOSRequest) => {
    const id = chat.sessionId
    switch (request.action) {
      case "status":
        return {
          ...(await deps.signing()),
          cloud: await cloudStatus(deps),
          target: publicTarget(targets.get(id))
        }
      case "devices":
        return (await deps.phones()).map(({ deviceId, name, available }) => ({
          deviceId,
          name,
          available
        }))
      case "request_setup":
        return setup(chat, request)
      case "build":
        return build(chat)
      case "distribute":
        return distribute(chat, request.buildId)
      default:
        throw new Error("Unknown iOS action.")
    }
  }

  return {
    enabled: deps.enabled,
    invoke: async (chat, request) => {
      await requireEnabled()
      if (request.action === "devices" || request.action === "status") return invoke(chat, request)
      if (busy.has(chat.sessionId))
        throw new Error("Another iOS operation is in progress in this chat.")
      busy.add(chat.sessionId)
      try {
        return await invoke(chat, request)
      } finally {
        busy.delete(chat.sessionId)
      }
    },
    installation: async (sessionId, buildId) => {
      await requireEnabled()
      const { state } = ownedBuild(sessionId, buildId)
      if (state.kind === "failed")
        throw new HttpFailure(409, "Upload failed. Ask to retry distribution.")
      if (state.kind !== "ready") return {}
      ready(state.download)
      return { url: state.download.url }
    }
  }
}

const cloudStatus = async (deps: Dependencies) => {
  try {
    await deps.cloud().check()
    return { available: true }
  } catch (error) {
    return {
      available: false,
      reason: error instanceof Error ? error.message : "Cloud unavailable"
    }
  }
}

const ready = ({ expiresAt }: Download) => {
  if (expiresAt <= Date.now())
    throw new HttpFailure(410, "The download expired. Ask for a new build.")
  return {
    outcome: "ready",
    expiresAt,
    next: "Open this chat on your iPhone and tap Install on iPhone."
  }
}

const publicTarget = (target?: Target) => {
  if (!target) return undefined
  const { project, scheme, teamId, phone } = target
  return { project, scheme, teamId, deviceId: phone.deviceId, device: phone.name }
}

const discard = (app: SignedPackage) => app.file.close().catch(() => undefined)
