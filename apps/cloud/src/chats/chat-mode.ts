import { CHOSEN_MODE, modeForStartedAgent, type ModeChoices } from "@codevisor/api"

import { decodeAttention } from "./chat-attention.js"

export const withCurrentMode = (
  attention: string | null,
  choices: ModeChoices | undefined
): ModeChoices | undefined => {
  const mode = decodeAttention(attention).state.currentModeId
  return mode === null ? choices : { ...choices, [CHOSEN_MODE]: mode }
}

export const childChoices = (
  attention: string | null,
  model: string | undefined,
  sameHarness: boolean
): ModeChoices | undefined => {
  const mode = childMode(decodeAttention(attention).state.currentModeId, sameHarness)
  if (mode === undefined && model === undefined) return undefined
  return { ...(model && { model }), ...(mode && { [CHOSEN_MODE]: mode }) }
}

const unrestricted: ReadonlySet<string> = new Set(["agent-full-access", "bypassPermissions"])

const childMode = (current: string | null, sameHarness: boolean): string | undefined => {
  if (current === null || unrestricted.has(current)) return undefined
  return modeForStartedAgent({ [CHOSEN_MODE]: current }, undefined, sameHarness)
}
