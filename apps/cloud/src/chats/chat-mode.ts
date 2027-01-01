import {
  CHOSEN_MODE,
  chosenMode,
  isNamedMode,
  modeForStartedAgent,
  type ModeChoices
} from "@codevisor/api"
import { quietAttention } from "@codevisor/chat-store"

import { decodeAttention, encodeAttention } from "./chat-attention.js"

interface ModedChat {
  readonly attention: string | null
  readonly choices: ModeChoices | undefined
}

export const startAttention = (choices: ModeChoices | undefined): { attention?: string } => {
  const mode = chosenMode(choices)
  if (mode === undefined || !isNamedMode(mode)) return {}

  const state = { ...quietAttention, currentModeId: mode }
  return { attention: encodeAttention({ state, held: false }).attention }
}

export const withCurrentMode = (chat: ModedChat): ModeChoices | undefined => {
  const mode = currentMode(chat)
  return mode === undefined ? chat.choices : { ...chat.choices, [CHOSEN_MODE]: mode }
}

export const childChoices = (
  parent: ModedChat,
  model: string | undefined,
  sameHarness: boolean
): ModeChoices | undefined => {
  const mode = childMode(currentMode(parent), sameHarness)
  if (mode === undefined && model === undefined) return undefined
  return { ...(model && { model }), ...(mode && { [CHOSEN_MODE]: mode }) }
}

const currentMode = ({ attention, choices }: ModedChat): string | undefined =>
  decodeAttention(attention).state.currentModeId ?? chosenMode(choices)

const unrestricted: ReadonlySet<string> = new Set(["agent-full-access", "bypassPermissions"])

const childMode = (current: string | undefined, sameHarness: boolean): string | undefined => {
  if (current === undefined || unrestricted.has(current)) return undefined
  return modeForStartedAgent({ [CHOSEN_MODE]: current }, undefined, sameHarness)
}
