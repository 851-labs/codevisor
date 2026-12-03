import {
  normalizePromptInput,
  type CreateSessionOptions,
  type HarnessAccountContext,
  type PromptAttachmentInput,
  type PromptInput
} from "@codevisor/agent-runtime"

import type {
  OAuthToken,
  WireAccount,
  WireAttachment,
  WirePromptInput,
  WireSessionOptions
} from "./protocol.js"

export interface AccountHooks {
  readonly beforeTurn: (account: number) => Promise<void>
  readonly oauthToken: (account: number, rejectedAccessToken?: string) => Promise<OAuthToken>
}

export const wireAccount = (account: HarnessAccountContext, ref: number): WireAccount => ({
  ref,
  id: account.id,
  profileKind: account.profileKind,
  ...(account.env === undefined ? {} : { env: account.env }),
  ...(account.unsetEnv === undefined ? {} : { unsetEnv: account.unsetEnv }),
  beforeTurn: account.beforeTurn !== undefined,
  oauth: account.oauth !== undefined
})

export const accountFromWire = (wire: WireAccount, hooks: AccountHooks): HarnessAccountContext => ({
  id: wire.id,
  profileKind: wire.profileKind,
  ...(wire.env === undefined ? {} : { env: wire.env }),
  ...(wire.unsetEnv === undefined ? {} : { unsetEnv: wire.unsetEnv }),
  ...(wire.beforeTurn ? { beforeTurn: () => hooks.beforeTurn(wire.ref) } : {}),
  ...(wire.oauth
    ? { oauth: { token: (rejected?: string) => hooks.oauthToken(wire.ref, rejected) } }
    : {})
})

export const wirePromptInput = (input: string | PromptInput): WirePromptInput => {
  const { text, attachments } = normalizePromptInput(input)
  if (attachments === undefined) return { text }

  return { text, attachments: attachments.map(wireAttachment) }
}

export const promptInputFromWire = (wire: WirePromptInput): PromptInput => {
  if (wire.attachments === undefined) return { text: wire.text }

  return { text: wire.text, attachments: wire.attachments.map(attachmentFromWire) }
}

export const wireSessionOptions = (
  options: CreateSessionOptions,
  inspectionSteps: number | undefined
): WireSessionOptions => {
  const { inspectionSteps: _steps, ...rest } = options
  return inspectionSteps === undefined ? rest : { ...rest, inspectionSteps }
}

export const sessionOptionsFromWire = (
  wire: WireSessionOptions,
  enterStep: (ref: number, step: string) => void
): CreateSessionOptions => {
  const { inspectionSteps, ...rest } = wire
  if (inspectionSteps === undefined) return rest

  return { ...rest, inspectionSteps: { enter: (step) => enterStep(inspectionSteps, step) } }
}

const wireAttachment = (attachment: PromptAttachmentInput): WireAttachment => {
  const { inline, ...rest } = attachment
  if (inline === undefined) return rest

  return { ...rest, inline: { mimeType: inline.mimeType, base64: inline.data.toString("base64") } }
}

const attachmentFromWire = (wire: WireAttachment): PromptAttachmentInput => {
  const { inline, ...rest } = wire
  if (inline === undefined) return rest

  return {
    ...rest,
    inline: { mimeType: inline.mimeType, data: Buffer.from(inline.base64, "base64") }
  }
}
