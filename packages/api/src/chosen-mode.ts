import { Schema } from "effect"

import type { AgentCallerDefaults } from "./agents.js"
import { isRecord } from "./records.js"
import { SessionModeState, type CanonicalModeId, type SessionMode } from "./session-config.js"

export const CHOSEN_MODE = "mode"

export type ModeChoices = Readonly<Record<string, string>>

export const isPlanModeId = (modeId: string): boolean => planPattern.test(modeId)

export const isPlanMode = (mode: SessionMode): boolean =>
  mode.canonicalId === "plan" || isPlanModeId(mode.id)

export const chosenMode = (choices: ModeChoices | undefined): string | undefined =>
  choices?.[CHOSEN_MODE]

export const withoutModeChoices = (choices: ModeChoices): ModeChoices => {
  const { [CHOSEN_MODE]: _mode, [modeBeforePlan]: _before, ...others } = choices
  return others
}

export const isModeChoice = (configId: string): boolean => modeKeys.has(configId)

export const modeChoices = (choices: ModeChoices | undefined): ModeChoices =>
  Object.fromEntries(Object.entries(choices ?? {}).filter(([id]) => isModeChoice(id)))

export const withoutPlanChoice = (choices: ModeChoices | undefined): ModeChoices | undefined => {
  const chosen = chosenMode(choices)
  if (choices === undefined || chosen === undefined || !isPlanModeId(chosen)) return choices

  const before = choices[modeBeforePlan]
  return { ...withoutModeChoices(choices), ...(before && { [CHOSEN_MODE]: before }) }
}

export const withChosenMode = (
  choices: ModeChoices | undefined,
  modes: SessionModeState | undefined,
  modeId: string
): ModeChoices => {
  const others = withoutModeChoices(choices ?? {})
  const before = isPlan(modes, modeId) ? workingMode(choices, modes) : undefined
  return {
    ...others,
    [CHOSEN_MODE]: modeId,
    ...(before === undefined ? {} : { [modeBeforePlan]: before })
  }
}

export const modeAfterPlan = (
  choices: ModeChoices | undefined,
  modes: SessionModeState | undefined
): string | undefined => {
  const current = modes?.availableModes.find((mode) => mode.id === modes.currentModeId)
  if (modes === undefined || current === undefined || !isPlanMode(current)) return undefined

  const before = choices?.[modeBeforePlan]
  if (before === undefined) return unrestrictedMode(modes)
  return offeredMode(modes, before) ?? before
}

export const followsAgentMode = (
  choices: ModeChoices | undefined,
  modes: SessionModeState | undefined,
  announced: string
): ModeChoices | undefined => {
  const chosen = chosenMode(choices)
  if (chosen === undefined || isPlan(modes, chosen) === isPlan(modes, announced)) return undefined

  if (isPlan(modes, announced)) return withChosenMode(choices, modes, announced)
  return withChosenMode(choices, modes, choices?.[modeBeforePlan] ?? announced)
}

export const modeForStartedAgent = (
  choices: ModeChoices | undefined,
  modes: SessionModeState | undefined,
  sameHarness: boolean
): string | undefined => {
  const chosen = chosenMode(choices)
  if (chosen === undefined || chosen.startsWith(accessPrefix)) return chosen

  const access = accessOf(modes, chosen)
  if (sameHarness && access !== "plan") return chosen
  if (access === "fullAccess") return undefined
  return `${accessPrefix}${access === "autoEdit" ? "autoEdit" : "ask"}`
}

export interface AgentStarter {
  readonly harnessId: string
  readonly configSelections?: ModeChoices | undefined
}

export const AGENT_START = "codevisor.agents.start"

export const inStartersMode = <Args>(
  path: string,
  args: Args,
  starter: AgentStarter | undefined,
  modes?: SessionModeState
): Args | (Args & { readonly callerDefaults: AgentCallerDefaults }) => {
  if (path !== AGENT_START || starter === undefined) return args
  if (!isRecord(args)) return args

  const sameHarness = (args.harness ?? starter.harnessId) === starter.harnessId
  const mode = modeForStartedAgent(starter.configSelections, modes, sameHarness)
  const { configSelections: own, ...given } = isRecord(args.callerDefaults)
    ? args.callerDefaults
    : {}
  if (mode === undefined && own === undefined) return args
  return {
    ...args,
    callerDefaults: {
      ...given,
      harness: starter.harnessId,
      ...(mode === undefined ? {} : { configSelections: { [CHOSEN_MODE]: mode } })
    }
  }
}

export const offeredMode = (
  modes: SessionModeState | undefined,
  chosen: string
): string | undefined => {
  const available = modes?.availableModes ?? []
  if (!chosen.startsWith(accessPrefix)) return available.find((mode) => mode.id === chosen)?.id

  const fitting = accessesWithin[chosen.slice(accessPrefix.length)] ?? []
  return fitting.flatMap((access) => available.filter((mode) => mode.canonicalId === access))[0]?.id
}

export const isNamedMode = (chosen: string): boolean => !chosen.startsWith(accessPrefix)

export const chosenModeName = (modes: SessionModeState | undefined, chosen: string): string => {
  const mode = modes?.availableModes.find(({ id }) => id === chosen)
  if (mode !== undefined) return mode.name
  return accessNames[chosen.slice(accessPrefix.length)] ?? chosen
}

export const modesIn = (runtime: unknown): SessionModeState | undefined => {
  const modes = isRecord(runtime) ? runtime.modes : undefined
  return isModeState(modes) ? modes : undefined
}

const isModeState = Schema.is(SessionModeState)
const modeBeforePlan = "modeBeforePlan"
const modeKeys: ReadonlySet<string> = new Set([CHOSEN_MODE, modeBeforePlan])
const accessPrefix = "access:"
const planPattern = /^plan/i
const accessesWithin: Readonly<Record<string, ReadonlyArray<CanonicalModeId>>> = {
  ask: ["readOnly", "ask"],
  autoEdit: ["autoEdit", "ask", "readOnly"]
}
const knownAccess: Readonly<Record<string, CanonicalModeId>> = {
  "agent-full-access": "fullAccess",
  bypassPermissions: "fullAccess",
  acceptEdits: "autoEdit"
}
const accessNames: Readonly<Record<string, string>> = {
  ask: "Ask first",
  autoEdit: "Accept edits"
}

const accessOf = (
  modes: SessionModeState | undefined,
  modeId: string
): CanonicalModeId | undefined => {
  if (isPlan(modes, modeId)) return "plan"
  const offered = modes?.availableModes.find((mode) => mode.id === modeId)
  return offered === undefined ? knownAccess[modeId] : offered.canonicalId
}

const isPlan = (modes: SessionModeState | undefined, modeId: string): boolean => {
  const mode = modes?.availableModes.find(({ id }) => id === modeId)
  return mode === undefined ? isPlanModeId(modeId) : isPlanMode(mode)
}

const workingMode = (
  choices: ModeChoices | undefined,
  modes: SessionModeState | undefined
): string | undefined =>
  [chosenMode(choices), choices?.[modeBeforePlan], modes?.currentModeId].find(
    (modeId) => modeId !== undefined && !isPlan(modes, modeId)
  )

const unrestrictedMode = (modes: SessionModeState): string | undefined =>
  (
    modes.availableModes.find((mode) => mode.canonicalId === "fullAccess") ??
    modes.availableModes.find((mode) => !isPlanMode(mode))
  )?.id
