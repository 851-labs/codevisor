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

interface ChildOrder {
  readonly model: string | undefined
  readonly mode: string | undefined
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
  { model, mode: startersMode }: ChildOrder,
  sameHarness: boolean
): ModeChoices | undefined => {
  const mode = startersMode ?? childMode(currentMode(parent), sameHarness)
  if (mode === undefined && model === undefined) return undefined
  return { ...(model && { model }), ...(mode && { [CHOSEN_MODE]: mode }) }
}

const currentMode = ({ attention, choices }: ModedChat): string | undefined =>
  decodeAttention(attention).state.currentModeId ?? chosenMode(choices)

const childMode = (current: string | undefined, sameHarness: boolean): string | undefined =>
  current === undefined
    ? undefined
    : modeForStartedAgent({ [CHOSEN_MODE]: current }, undefined, sameHarness)
