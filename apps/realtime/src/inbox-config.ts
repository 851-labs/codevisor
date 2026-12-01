import type { RealtimeBindings } from "./env.js"

export const INBOXES_OFF =
  "Webhook inboxes are turned off on this Codevisor Cloud: HOOKS_BASE_URL isn't set"

export const hooksBaseUrl = (env: Pick<RealtimeBindings, "HOOKS_BASE_URL">): string | undefined =>
  env.HOOKS_BASE_URL || undefined

export const inboxUrl = (hooksBase: string, inboxId: string): string => `${hooksBase}/i/${inboxId}`
