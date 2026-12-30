import { randomUUID } from "node:crypto"

import { parseRemoteSessionKey } from "@codevisor/api"
import type { IOSChat, IOSDistribution, IOSRequest } from "@codevisor/automation"

import { HttpFailure } from "../server-context.js"
import type { BuildAudience } from "./build-audience.js"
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
  readonly machineId: string
  readonly canShow: BuildAudience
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
  readonly expiresAt: number
  readonly shownIn: Set<string>
  state:
    | { kind: "built" }
    | { kind: "offered" }
    | { kind: "uploading"; task: Promise<Download> }
    | { kind: "ready"; download: Download }
}

export interface IOSService extends IOSDistribution {
  readonly download: (sessionId: string, buildId: string) => Promise<{ url: string }>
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
      expiresAt: Date.now() + keepBuildFor,
      shownIn: new Set(),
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
    if (!item || item.sessionId.toLowerCase() !== sessionId.toLowerCase()) throw buildGone()
    return item
  }

  const showableBuild = async (callerKey: string, id: string) => {
    const item = builds.get(id)
    if (!item || !(await deps.canShow(item.sessionId, callerKey))) throw buildGone()
    return item
  }

  const distribute = async (chat: IOSChat, buildId: string) => {
    const item = await showableBuild(chat.sessionId, buildId)
    if (needsCard(item, chat.sessionId)) {
      const { title, version, marketingVersion, iconPNGBase64 } = item.app
      await chat.showBuild({
        buildId,
        title,
        version,
        marketingVersion,
        iconPNGBase64,
        expiresAt: item.expiresAt,
        sessionId: item.sessionId,
        machineId: deps.machineId
      })
      item.shownIn.add(chat.sessionId)
      if (item.state.kind === "built") item.state = { kind: "offered" }
    }
    return {
      outcome: "ready",
      expiresAt: item.expiresAt,
      next: "Tap Download on the iPhone build card in this chat."
    }
  }

  const upload = async (item: Build): Promise<Download> => {
    try {
      await requireEnabled()
      const cloud = deps.cloud()
      await cloud.check()
      const download = await cloud.upload(item.app, deps.enabled)
      item.state = { kind: "ready", download }
      await discard(item.app)
      return download
    } catch (error) {
      item.state = { kind: "offered" }
      throw error
    }
  }

  const download = async (sessionId: string, buildId: string) => {
    await requireEnabled()
    const item = ownedBuild(sessionId, buildId)
    if (item.state.kind === "built") throw new HttpFailure(404, "Download unavailable.")
    if (item.state.kind === "ready") return link(item.state.download)
    if (item.state.kind === "offered") item.state = { kind: "uploading", task: upload(item) }
    return link(await item.state.task)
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
    download,
    installation: async (sessionId, buildId) => {
      await requireEnabled()
      const { state } = ownedBuild(sessionId, buildId)
      if (state.kind !== "ready") return {}
      return link(state.download)
    }
  }
}

const buildGone = () =>
  new HttpFailure(404, "This build is unavailable or expired. Ask for a new build.")

const needsCard = (item: Build, callerKey: string): boolean =>
  parseRemoteSessionKey(callerKey) !== undefined || !item.shownIn.has(callerKey)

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

const link = ({ expiresAt, url }: Download) => {
  if (expiresAt <= Date.now())
    throw new HttpFailure(410, "The download expired. Ask for a new build.")
  return { url }
}

const publicTarget = (target?: Target) => {
  if (!target) return undefined
  const { project, scheme, teamId, phone } = target
  return { project, scheme, teamId, deviceId: phone.deviceId, device: phone.name }
}

const discard = (app: SignedPackage) => app.file.close().catch(() => undefined)
