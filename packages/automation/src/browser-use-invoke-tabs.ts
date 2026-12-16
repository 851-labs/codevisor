import type { CallToolResult } from "@modelcontextprotocol/server"

import {
  discardTargetState,
  jsonResult,
  numberArgument,
  pageTargets,
  stringArgument,
  waitForCreatedTarget
} from "./browser-cdp-engine.js"
import type { BrowserRuntime, TargetInfo } from "./browser-cdp-engine.js"
import { awaitsDialogAnswer } from "./browser-dialog-guard.js"
import { waitForTargetsClosed } from "./browser-runtime-lifecycle.js"
import {
  bringTabToFront,
  forgetTabHandoff,
  tabHandoff,
  type TabHandoff
} from "./browser-tab-handoff.js"
import type { BrowserToolSessionState } from "./browser-use-invoke-types.js"
import type { BrowserBackend } from "./browser-use-provider-types.js"
import { isStringArray } from "./unknown-values.js"

export interface BrowserTabInvocation {
  readonly active: BrowserRuntime
  readonly args: Readonly<Record<string, unknown>>
  readonly backend: BrowserBackend
  readonly sessionKey: string
  readonly state: BrowserToolSessionState
  readonly toolName: string
  readonly groupCreated: () => Promise<void>
  readonly releaseInput: () => void
}

export type BrowserTabTool = (tab: BrowserTabInvocation) => Promise<CallToolResult>

export const blankPageUrl = "about:blank"

export const tabTool = (toolName: string): BrowserTabTool | undefined => {
  switch (toolName) {
    case "finalizeTabs":
      return finalizeTabs
    case "markTab":
      return markTab
    case "user.closeTab":
      return closeUserTab
    case "tabs":
      return tabs
    default:
      return undefined
  }
}

export const selectCreatedTarget = (
  state: BrowserToolSessionState,
  sessionKey: string,
  targetId: string
): void => {
  state.selectedTargets.set(sessionKey, targetId)
  controlledTargets(state, sessionKey).set(targetId, "created")
}

export const requireClosableTab = (
  state: BrowserToolSessionState,
  sessionKey: string,
  targetId: string
): void => {
  const origin = state.sessionTargets.get(sessionKey)?.get(targetId)
  if (origin !== "created" && origin !== "kept")
    throw new Error(
      "This session can only close tabs it opened. If the user asked to close a specific tab, use browser.user.closeTab with a fresh entry from browser.user.openTabs()."
    )
}

type TabOrigin = "created" | "claimed" | "kept"

interface FinalizedTabs {
  readonly kept: string[]
  readonly closed: string[]
  readonly released: string[]
  readonly failed: string[]
}

const finalizeTabs = (tab: BrowserTabInvocation): Promise<CallToolResult> => {
  if (tab.args.native === true) return finalizeNativeTabs(tab)
  return finalizeSelectedTab(tab)
}

const finalizeNativeTabs = async (tab: BrowserTabInvocation): Promise<CallToolResult> => {
  const { active, sessionKey, state } = tab
  const owned = state.sessionTargets.get(sessionKey) ?? new Map<string, TabOrigin>()
  const handoff = handoffFor(tab)
  if (handoff.frontId !== undefined && owned.has(handoff.frontId))
    await bringTabToFront(active, handoff.frontId)

  const finalized: FinalizedTabs = { kept: [], closed: [], released: [], failed: [] }
  for (const [targetId, origin] of owned) {
    if (closesOnFinalize(origin, targetId, handoff)) {
      try {
        await closeTarget(active, targetId)
        finalized.closed.push(targetId)
      } catch {
        finalized.failed.push(targetId)
      }
      discardTargetState(active, targetId)
    } else {
      recordUnclosed(finalized, targetId, origin)
      await releaseUnlessDialogOpen(active, targetId)
    }
  }
  await waitForTargetsClosed(active, finalized.closed)

  rememberKeptTargets(tab, finalized.kept, (id) => rememberedOrigin(owned.get(id), id, handoff))
  forgetTabHandoff(state, sessionKey)
  forgetSelection(tab)
  const { kept, closed, released, failed } = finalized
  return jsonResult({
    finalized: true,
    kept,
    closed,
    released,
    ...(failed.length === 0 ? {} : { failed })
  })
}

const handoffFor = ({ args, backend, sessionKey, state }: BrowserTabInvocation) => {
  const requestedKeepIds = args.keepIds === undefined ? [] : args.keepIds
  if (!isStringArray(requestedKeepIds)) throw new Error("keepIds must be an array of tab ids")
  return tabHandoff({
    backend,
    requestedKeepIds,
    sessionKey,
    state,
    turnEnded: args.turnEnded === true
  })
}

const closesOnFinalize = (origin: TabOrigin, targetId: string, handoff: TabHandoff): boolean =>
  origin === "created" && !handoff.keepsAll && !handoff.keepIds.has(targetId)

const recordUnclosed = (finalized: FinalizedTabs, targetId: string, origin: TabOrigin): void => {
  if (origin === "claimed") finalized.released.push(targetId)
  else finalized.kept.push(targetId)
}

const rememberKeptTargets = (
  { sessionKey, state }: BrowserTabInvocation,
  kept: string[],
  originOf: (targetId: string) => TabOrigin
): void => {
  if (kept.length === 0) state.sessionTargets.delete(sessionKey)
  else state.sessionTargets.set(sessionKey, new Map(kept.map((id) => [id, originOf(id)])))
}

const rememberedOrigin = (
  origin: TabOrigin | undefined,
  targetId: string,
  handoff: TabHandoff
): TabOrigin => {
  if (origin === "created" && !handoff.keepIds.has(targetId)) return "created"
  return "kept"
}

const finalizeSelectedTab = async (tab: BrowserTabInvocation): Promise<CallToolResult> => {
  const { active, args, sessionKey, state } = tab
  const targetId = state.selectedTargets.get(sessionKey)
  if (targetId === undefined) return jsonResult({ finalized: true, tabsClosed: false })

  const tabSessionId = active.sessions.get(targetId)
  if (args.close === true) {
    requireClosableTab(state, sessionKey, targetId)
    await closeTarget(active, targetId)
  } else if (tabSessionId !== undefined) await detachTarget(active, tabSessionId)
  forgetTarget(tab, targetId)
  forgetSelection(tab)
  return jsonResult({ finalized: true, tabsClosed: args.close === true })
}

const markTab = async ({ args, sessionKey, state }: BrowserTabInvocation) => {
  const status = stringArgument(args, "status")
  if (!isTabDisposition(status)) throw new Error("status must be deliverable or handoff")
  const targetId = typeof args.id === "string" ? args.id : state.selectedTargets.get(sessionKey)
  if (targetId === undefined) throw new Error("There is no selected tab to mark")

  const dispositions = state.sessionDispositions.get(sessionKey) ?? new Map()
  dispositions.set(targetId, status)
  state.sessionDispositions.set(sessionKey, dispositions)
  return jsonResult({ id: targetId, status })
}

const isTabDisposition = (status: string): status is "deliverable" | "handoff" =>
  status === "deliverable" || status === "handoff"

const tabs = (tab: BrowserTabInvocation): Promise<CallToolResult> => {
  if (tab.args.action === "new") return openTab(tab)
  return changeTabs(tab)
}

const openTab = async (tab: BrowserTabInvocation): Promise<CallToolResult> => {
  const { active, args, sessionKey, state } = tab
  const url = typeof args.url === "string" ? args.url : blankPageUrl
  const created = await createTab(tab, url)
  selectCreatedTarget(state, sessionKey, created.targetId)
  const targets = await waitForCreatedTarget(active, created.targetId, url)
  await tab.groupCreated()
  return listTabs(tab, targets)
}

const createTab = async (tab: BrowserTabInvocation, url: string) => {
  const create = () =>
    tab.active.connection.send<{ targetId: string }>("Target.createTarget", { url })
  if (tab.backend !== "managed") return create()

  const before = new Set((await pageTargets(tab.active)).map((target) => target.targetId))
  return create().catch((cause: unknown) => closeStrayTabs(tab, before, cause))
}

const closeStrayTabs = async (
  { active, state }: BrowserTabInvocation,
  before: ReadonlySet<string>,
  cause: unknown
): Promise<never> => {
  const owned = new Set([...state.sessionTargets.values()].flatMap((map) => [...map.keys()]))
  const after = await pageTargets(active).catch(() => [])
  for (const target of after) {
    if (knownTab(target, before, owned)) continue
    await closeTarget(active, target.targetId).catch(() => undefined)
  }
  throw cause
}

const knownTab = (target: TargetInfo, before: ReadonlySet<string>, owned: ReadonlySet<string>) =>
  before.has(target.targetId) || owned.has(target.targetId)

const changeTabs = async (tab: BrowserTabInvocation): Promise<CallToolResult> => {
  const { active, args, sessionKey, state } = tab
  const action = stringArgument(args, "action")
  const targets = await pageTargets(active)
  switch (action) {
    case "select":
      selectTab(tab, targets)
      break
    case "close": {
      const selectedId = state.selectedTargets.get(sessionKey)
      const target = tabToClose(args, targets, selectedId)
      requireClosableTab(state, sessionKey, target.targetId)
      await closeTab(tab, target.targetId)
      break
    }
    case "list":
      break
    default:
      throw new Error("tabs.action must be list, new, close, or select")
  }
  return listTabs(tab, targets)
}

const selectTab = ({ args, sessionKey, state }: BrowserTabInvocation, targets: TargetInfo[]) => {
  const target = requestedTab(args, targets)
  if (observedTabChanged(args, target)) {
    throw new Error("The observed user tab changed. List user tabs again before claiming it.")
  }

  state.selectedTargets.set(sessionKey, target.targetId)
  const controlled = controlledTargets(state, sessionKey)
  if (!controlled.has(target.targetId)) controlled.set(target.targetId, "claimed")
}

const requestedTab = (args: Readonly<Record<string, unknown>>, targets: TargetInfo[]) => {
  if (typeof args.id === "string") return tabWithId(targets, args.id)

  const index = numberArgument(args, "index")
  const target = targets[index]
  if (target === undefined) throw new Error(`No browser tab at index ${index}`)
  return target
}

const tabWithId = (targets: TargetInfo[], id: string): TargetInfo => {
  const target = findTab(targets, id)
  if (target === undefined) throw new Error(`No browser tab with id ${id}`)
  return target
}

const observedTabChanged = (args: Readonly<Record<string, unknown>>, target: TargetInfo) =>
  (typeof args.title === "string" && args.title !== target.title) ||
  (typeof args.url === "string" && args.url !== target.url)

const tabToClose = (
  args: Readonly<Record<string, unknown>>,
  targets: TargetInfo[],
  selectedId: string | undefined
): TargetInfo => {
  const target = closeCandidate(args, targets, selectedId)
  if (target === undefined) throw new Error("There is no browser tab to close")
  return target
}

const closeCandidate = (
  args: Readonly<Record<string, unknown>>,
  targets: TargetInfo[],
  selectedId: string | undefined
): TargetInfo | undefined => {
  if (typeof args.id === "string") return findTab(targets, args.id)
  if (typeof args.index === "number") return targets[args.index]
  return findTab(targets, selectedId)
}

const findTab = (targets: TargetInfo[], id: string | undefined): TargetInfo | undefined =>
  targets.find((candidate) => candidate.targetId === id)

const closeUserTab = async (tab: BrowserTabInvocation): Promise<CallToolResult> => {
  const { args, active } = tab
  if (typeof args.id !== "string" || typeof args.title !== "string" || typeof args.url !== "string")
    throw new Error("closeTab expects a tab returned by browser.user.openTabs().")

  const target = tabWithId(await pageTargets(active), args.id)
  if (observedTabChanged(args, target))
    throw new Error("The observed user tab changed. List user tabs again before closing it.")

  await closeTab(tab, target.targetId)
  return jsonResult({ closed: target.targetId })
}

const closeTab = async (tab: BrowserTabInvocation, targetId: string): Promise<void> => {
  const { active, state, sessionKey } = tab
  await closeTarget(active, targetId)
  if (state.selectedTargets.get(sessionKey) === targetId) state.selectedTargets.delete(sessionKey)
  state.sessionDispositions.get(sessionKey)?.delete(targetId)
  forgetTarget(tab, targetId)
}

const listTabs = ({ args, sessionKey, state }: BrowserTabInvocation, targets: TargetInfo[]) => {
  const selectedId = state.selectedTargets.get(sessionKey)
  const controlledTabs = state.sessionTargets.get(sessionKey)
  return jsonResult({
    tabs: scopedTabs(args, targets, controlledTabs).map((target, index) => ({
      id: target.targetId,
      index,
      selected: target.targetId === selectedId,
      ...(target.groupId === undefined ? {} : { groupId: target.groupId }),
      ...(controlledTabs?.has(target.targetId) === true
        ? { origin: controlledTabs.get(target.targetId) }
        : {}),
      title: target.title,
      url: target.url
    }))
  })
}

const scopedTabs = (
  args: Readonly<Record<string, unknown>>,
  targets: TargetInfo[],
  controlledTabs: ReadonlyMap<string, TabOrigin> | undefined
): TargetInfo[] => {
  if (args.scope !== "session") return targets
  return targets.filter((target) => controlledTabs?.has(target.targetId) === true)
}

const closeTarget = async (active: BrowserRuntime, targetId: string): Promise<void> => {
  const result = await active.connection.send<{ success?: boolean }>("Target.closeTarget", {
    targetId
  })
  if (result.success === false) throw new Error("The browser could not close that tab.")
}

const releaseUnlessDialogOpen = async (active: BrowserRuntime, targetId: string): Promise<void> => {
  if (awaitsDialogAnswer(active, targetId)) return

  const tabSessionId = active.sessions.get(targetId)
  if (tabSessionId !== undefined) await detachTarget(active, tabSessionId).catch(() => undefined)
  discardTargetState(active, targetId)
}

const detachTarget = (active: BrowserRuntime, sessionId: string) =>
  active.connection.send("Target.detachFromTarget", { sessionId })

const forgetTarget = ({ active, sessionKey, state }: BrowserTabInvocation, targetId: string) => {
  discardTargetState(active, targetId)
  state.sessionTargets.get(sessionKey)?.delete(targetId)
}

const forgetSelection = ({ releaseInput, sessionKey, state }: BrowserTabInvocation): void => {
  state.selectedTargets.delete(sessionKey)
  releaseInput()
}

const controlledTargets = (state: BrowserToolSessionState, sessionKey: string) => {
  const controlled = state.sessionTargets.get(sessionKey) ?? new Map<string, TabOrigin>()
  state.sessionTargets.set(sessionKey, controlled)
  return controlled
}
