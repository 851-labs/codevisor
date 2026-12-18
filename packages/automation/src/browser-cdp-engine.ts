import type { ChildProcess } from "node:child_process"

import type { CallToolResult } from "@modelcontextprotocol/server"

import { delay, evaluatedValue, type CdpConnection } from "./browser-cdp.js"
import { sendUnlessDialogOpens } from "./browser-dialog-race.js"
import { assertReadOnlyFunction } from "./browser-evaluate-guard.js"
import {
  attachedFrameSession,
  autoAttachFrames,
  enableSessionDomains,
  forgetFrameSessions,
  tabSessionIds,
  tabSessionOf
} from "./browser-frame-sessions.js"
import { withholdTabLocation } from "./browser-location-baseline.js"
import { expectRecord, expectString } from "./unknown-values.js"

export interface TargetInfo {
  readonly targetId: string
  readonly type: string
  readonly title: string
  readonly url: string
  readonly groupId?: number
}

export interface BrowserSnapshot {
  readonly id: string
  readonly targets: ReadonlyMap<string, number>
  readonly frames: ReadonlyMap<string, string>
  readonly lines: ReadonlyArray<string>
  readonly clipped: boolean
}

export interface NativeBrowserHost {
  readonly id: string
  readonly name: string
  readonly showing: boolean
}

export interface BrowserRuntime {
  readonly native?: boolean
  readonly defaultViewport?: { readonly width: number; readonly height: number }
  nativeHost?: NativeBrowserHost
  synchronizeCookies?: () => Promise<void>
  readonly connection: CdpConnection
  readonly processHandle: ChildProcess | undefined
  readonly owned: boolean
  readonly sessions: Map<string, string>
  readonly pendingAttachments: Map<string, Promise<string>>
  readonly staleSessions: Map<string, string>
  readonly frameParents: Map<string, string>
  readonly snapshots: Map<string, BrowserSnapshot>
  readonly eventLog: Array<{
    readonly method: string
    readonly params: Readonly<Record<string, unknown>>
    readonly sequence: number
    readonly sessionId?: string
  }>
  readonly logs: Map<string, Array<Readonly<Record<string, unknown>>>>
  readonly dialogs: Map<string, Readonly<Record<string, unknown>>>
  readonly fileChoosers: Map<
    string,
    { readonly sessionId: string; readonly tabSessionId?: string; readonly backendNodeId: number }
  >
  readonly downloads: Map<
    string,
    {
      readonly guid: string
      readonly url: string
      readonly suggestedFilename: string
      readonly path?: string
      readonly state?: string
    }
  >
  readonly eventDisposers: Array<() => void>
  eventSequence: number
  tabOrder: string[]
  queue: Promise<void>
}

export interface ResolvedElement {
  readonly backendNodeId: number
  readonly objectId: string
  readonly x: number
  readonly y: number
  readonly width: number
  readonly height: number
}

export interface PageHandle {
  readonly snapshotKey?: string
  readonly target: TargetInfo
  readonly sessionId: string
}

export const jsonResult = (value: unknown, isError = false): CallToolResult => ({
  content: [{ type: "text", text: JSON.stringify(value, null, 2) }],
  ...(isError ? { isError: true } : {})
})

export const openDialog = (
  runtime: BrowserRuntime,
  page: PageHandle
): Readonly<Record<string, unknown>> | undefined =>
  runtime.dialogs.get(tabSessionOf(runtime, page.sessionId))

export const pageResult = async (
  runtime: BrowserRuntime,
  page: PageHandle,
  value: Readonly<Record<string, unknown>>
): Promise<CallToolResult> => {
  const dialog = openDialog(runtime, page)
  let info: { url: string; title: string }
  if (dialog === undefined) info = await pageInformation(runtime, page)
  else info = { url: page.target.url, title: page.target.title }
  return {
    content: [
      {
        type: "text",
        text: `Page URL: ${info.url}\n${JSON.stringify(
          {
            ...value,
            page: info,
            ...(dialog === undefined ? {} : { dialogOpened: true })
          },
          null,
          2
        )}`
      }
    ]
  }
}

export const pageTargets = async (runtime: BrowserRuntime): Promise<TargetInfo[]> => {
  const response = await runtime.connection.send<{ targetInfos: TargetInfo[] }>("Target.getTargets")
  const targets = response.targetInfos.filter((target) => target.type === "page")
  const live = new Set(targets.map((target) => target.targetId))
  runtime.tabOrder = runtime.tabOrder.filter((id) => live.has(id))
  for (const target of targets) {
    if (!runtime.tabOrder.includes(target.targetId)) runtime.tabOrder.push(target.targetId)
  }
  const byId = new Map(targets.map((target) => [target.targetId, target]))
  return runtime.tabOrder.flatMap((id) => {
    const target = byId.get(id)
    return target === undefined ? [] : [target]
  })
}

const discardSessionArtifacts = (runtime: BrowserRuntime, sessionId: string): void => {
  for (const frameSessionId of tabSessionIds(runtime, sessionId))
    runtime.logs.delete(frameSessionId)
  forgetFrameSessions(runtime, sessionId)
  runtime.dialogs.delete(sessionId)
  for (const [chooserId, chooser] of runtime.fileChoosers) {
    if (chooser.sessionId === sessionId) runtime.fileChoosers.delete(chooserId)
  }
}

export const invalidateTargetSession = (
  runtime: BrowserRuntime,
  sessionId: string
): string | undefined => {
  const targetId =
    [...runtime.sessions].find(([, candidate]) => candidate === sessionId)?.[0] ??
    runtime.staleSessions.get(sessionId)
  if (targetId === undefined) return undefined
  if (runtime.sessions.get(targetId) === sessionId) runtime.sessions.delete(targetId)
  for (const [staleSessionId, staleTargetId] of runtime.staleSessions) {
    if (staleTargetId === targetId) runtime.staleSessions.delete(staleSessionId)
  }
  runtime.staleSessions.set(sessionId, targetId)
  for (const key of runtime.snapshots.keys())
    if (key === targetId || key.endsWith(`:${targetId}`)) runtime.snapshots.delete(key)
  discardSessionArtifacts(runtime, sessionId)
  return targetId
}

export const discardTargetState = (runtime: BrowserRuntime, targetId: string): void => {
  const sessionId = runtime.sessions.get(targetId)
  runtime.sessions.delete(targetId)
  for (const key of runtime.snapshots.keys())
    if (key === targetId || key.endsWith(`:${targetId}`)) runtime.snapshots.delete(key)
  if (sessionId !== undefined) discardSessionArtifacts(runtime, sessionId)
  for (const [staleSessionId, staleTargetId] of runtime.staleSessions) {
    if (staleTargetId !== targetId) continue
    runtime.staleSessions.delete(staleSessionId)
    discardSessionArtifacts(runtime, staleSessionId)
  }
}

export const waitForCreatedTarget = async (
  runtime: BrowserRuntime,
  targetId: string,
  requestedUrl: string
): Promise<TargetInfo[]> => {
  const deadline = Date.now() + 2_000
  let targets: TargetInfo[] = []
  do {
    targets = await pageTargets(runtime)
    if (targets.some((target) => target.targetId === targetId)) return targets
    await delay(25)
  } while (Date.now() < deadline)

  const created: TargetInfo = {
    targetId,
    type: "page",
    title: "",
    url: requestedUrl
  }
  if (!runtime.tabOrder.includes(targetId)) runtime.tabOrder.push(targetId)
  const byId = new Map(targets.map((target) => [target.targetId, target]))
  byId.set(targetId, created)
  return runtime.tabOrder.flatMap((id) => {
    const target = byId.get(id)
    return target === undefined ? [] : [target]
  })
}

export const attachTarget = async (
  runtime: BrowserRuntime,
  targetId: string,
  parentSessionId?: string
): Promise<string> => {
  const pending = runtime.pendingAttachments.get(targetId)
  if (pending !== undefined) return pending
  const existing = runtime.sessions.get(targetId)
  if (existing !== undefined) return existing

  const attachment = attachNewTarget(runtime, targetId, parentSessionId)
  runtime.pendingAttachments.set(targetId, attachment)
  try {
    return await attachment
  } finally {
    runtime.pendingAttachments.delete(targetId)
  }
}

const attachNewTarget = async (
  runtime: BrowserRuntime,
  targetId: string,
  parentSessionId?: string
): Promise<string> => {
  if (parentSessionId !== undefined) {
    const adopted = await attachedFrameSession(runtime, targetId)
    if (adopted !== undefined) return adopted
  }

  const attached = await runtime.connection.sendOnce<{ sessionId: string }>(
    "Target.attachToTarget",
    {
      targetId,
      flatten: true
    },
    parentSessionId
  )
  await enableSessionDomains(runtime, attached.sessionId)
  if (parentSessionId === undefined && runtime.defaultViewport) {
    await resetViewport(runtime, attached.sessionId)
  }
  runtime.sessions.set(targetId, attached.sessionId)
  if (parentSessionId === undefined) {
    await autoAttachFrames(runtime, attached.sessionId)
    await withholdTabLocation(runtime, attached.sessionId)
  }
  return attached.sessionId
}

export const resetViewport = async (runtime: BrowserRuntime, sessionId: string): Promise<void> => {
  if (!runtime.defaultViewport) {
    await runtime.connection.send("Emulation.clearDeviceMetricsOverride", {}, sessionId)
    return
  }
  await runtime.connection.send(
    "Emulation.setDeviceMetricsOverride",
    { ...runtime.defaultViewport, deviceScaleFactor: 0, mobile: false },
    sessionId
  )
}

export const currentPage = async (
  runtime: BrowserRuntime,
  selectedTargets: Map<string, string>,
  sessionKey: string
): Promise<PageHandle> => {
  const targets = await pageTargets(runtime)
  const selected = selectedTargets.get(sessionKey)
  if (selected === undefined)
    throw new Error("No selected tab. Create a tab or claim an observed user tab first.")
  const target = targets.find((candidate) => candidate.targetId === selected)
  if (target === undefined)
    throw new Error("The selected browser tab was closed. Select an observed tab explicitly.")
  return {
    target,
    sessionId: await attachTarget(runtime, target.targetId),
    snapshotKey: `${sessionKey}:${target.targetId}`
  }
}

export const evaluate = async (
  runtime: BrowserRuntime,
  page: PageHandle,
  expression: string
): Promise<unknown> =>
  evaluatedValue(
    await runtime.connection.send(
      "Runtime.evaluate",
      { expression, returnByValue: true, awaitPromise: true },
      page.sessionId
    )
  )

export const evaluateReadOnly = async (
  runtime: BrowserRuntime,
  page: PageHandle,
  source: string,
  arg: unknown
): Promise<unknown> => {
  assertReadOnlyFunction(source)
  const response = await runtime.connection.send<{
    result: { value?: unknown; description?: string }
    exceptionDetails?: { text?: string; exception?: { description?: string } }
  }>(
    "Runtime.evaluate",
    {
      expression: `Promise.resolve((${source})(${JSON.stringify(arg)}))`,
      returnByValue: true,
      awaitPromise: true
    },
    page.sessionId
  )
  if (response.exceptionDetails !== undefined) {
    throw new Error(
      response.exceptionDetails.exception?.description ??
        response.exceptionDetails.text ??
        "Page evaluation failed"
    )
  }
  return response.result.value
}

export const waitForCdpEvent = (
  runtime: BrowserRuntime,
  method: string,
  sessionId: string | undefined,
  timeoutMs: number
): Promise<Readonly<Record<string, unknown>>> =>
  new Promise((resolve, reject) => {
    let finished = false
    const stop = runtime.connection.on(
      method,
      (params) => {
        if (finished) return
        finished = true
        clearTimeout(timer)
        stop()
        resolve(params)
      },
      sessionId
    )
    const timer = setTimeout(() => {
      if (finished) return
      finished = true
      stop()
      reject(new Error(`Timed out waiting for ${method}`))
    }, timeoutMs)
    timer.unref?.()
  })

export const pageInformation = async (
  runtime: BrowserRuntime,
  page: PageHandle
): Promise<{ url: string; title: string }> => {
  const info = expectRecord(
    await evaluate(runtime, page, "({ url: location.href, title: document.title })"),
    "Page information"
  )
  return {
    url: expectString(info.url, "Page URL"),
    title: expectString(info.title, "Page title")
  }
}

export const waitForReady = async (runtime: BrowserRuntime, page: PageHandle): Promise<void> => {
  const deadline = Date.now() + 15_000
  while (Date.now() < deadline) {
    const state = await readyStateUnlessDialogOpens(runtime, page)
    if (state === "interactive" || state === "complete" || state === "dialog") return
    await delay(100)
  }
  throw new Error("Timed out waiting for the page to become interactive")
}

const readyStateUnlessDialogOpens = async (
  runtime: BrowserRuntime,
  page: PageHandle
): Promise<unknown> => {
  if (openDialog(runtime, page) !== undefined) return "dialog"
  const read = await sendUnlessDialogOpens(runtime, page, "Runtime.evaluate", {
    expression: "document.readyState",
    returnByValue: true,
    awaitPromise: true
  }).catch(() => undefined)
  if (read === undefined) return "loading"
  if (read.dialogOpened) return "dialog"
  return evaluatedValue(read.result)
}

export const grantClipboardPermissions = async (
  runtime: BrowserRuntime,
  page: PageHandle
): Promise<void> => {
  const info = await pageInformation(runtime, page)
  let origin: string
  try {
    origin = new URL(info.url).origin
  } catch {
    return
  }
  const params = {
    origin,
    permissions: ["clipboardReadWrite", "clipboardSanitizedWrite"]
  }
  await runtime.connection
    .send("Browser.grantPermissions", params)
    .catch(() =>
      runtime.connection
        .send("Browser.grantPermissions", params, page.sessionId)
        .catch(() => undefined)
    )
}

export const actionResult = async (
  runtime: BrowserRuntime,
  page: PageHandle,
  action: string,
  extra: Readonly<Record<string, unknown>> = {}
): Promise<CallToolResult> => {
  await delay(100)
  return pageResult(runtime, page, {
    action,
    path: "cdp",
    delivered: true,
    verified: false,
    effect: "unverifiable",
    next: "Call snapshot to confirm the effect and obtain fresh refs.",
    ...extra
  })
}

export const verifiedActionResult = async (
  runtime: BrowserRuntime,
  page: PageHandle,
  action: string,
  extra: Readonly<Record<string, unknown>> = {}
): Promise<CallToolResult> => {
  await delay(50)
  return pageResult(runtime, page, {
    action,
    path: "cdp",
    delivered: true,
    verified: true,
    effect: "confirmed",
    ...extra
  })
}

export const numberArgument = (args: Readonly<Record<string, unknown>>, name: string): number => {
  const value = args[name]
  if (typeof value !== "number" || !Number.isFinite(value))
    throw new Error(`${name} must be a number`)
  return value
}

export const stringArgument = (args: Readonly<Record<string, unknown>>, name: string): string => {
  const value = args[name]
  if (typeof value !== "string") throw new Error(`${name} must be a string`)
  return value
}

export const booleanArgument = (args: Readonly<Record<string, unknown>>, name: string): boolean => {
  const value = args[name]
  if (typeof value !== "boolean") throw new Error(`${name} must be a boolean`)
  return value
}
