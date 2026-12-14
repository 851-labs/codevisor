export interface GmailPart {
  partId?: string | undefined
  mimeType?: string | undefined
  filename?: string | undefined
  headers?: Array<{ name: string; value: string }> | undefined
  body?: { data?: string | undefined; size?: number | undefined } | undefined
  parts?: Array<GmailPart> | undefined
}

export interface GmailMessage {
  id: string
  threadId: string
  labelIds: Array<string>
  snippet: string
  internalDate: string
  payload: GmailPart
  attachments: Array<Attachment>
}

export interface Attachment {
  id: string
  filename: string
  mimeType: string
  size: number
  inline: boolean
}

export interface AttachmentContent {
  attachment: Attachment
  content: Buffer
}

export interface GmailMessageList {
  messages: Array<{ id: string }>
  nextPageToken?: string | undefined
}

export interface GmailThread {
  id: string
  messages: Array<GmailMessage>
}

export interface GmailThreadList {
  threads: Array<{ id: string }>
  nextPageToken?: string | undefined
}

export interface GmailLabel {
  id: string
  name: string
  type: string
  color?: { backgroundColor: string; textColor: string } | undefined
  labelListVisibility?: string | undefined
  messageListVisibility?: string | undefined
}

export interface GmailDraft {
  id: string
  message: GmailMessage
}

export interface GmailSendAs {
  sendAsEmail: string
  displayName: string
  isPrimary: boolean
  isDefault: boolean
  verificationStatus?: string | undefined
}

export type MessageFormat = "metadata" | "full"

export interface LabelChange {
  add: ReadonlyArray<string>
  remove: ReadonlyArray<string>
}

export interface LabelFields {
  name?: string | undefined
  color?: { backgroundColor: string; textColor: string } | undefined
  labelListVisibility?: string | undefined
  messageListVisibility?: string | undefined
}

export interface Outgoing {
  raw: string
  threadId: string | undefined
}

export interface Page {
  query: string
  maxResults: number
  pageToken: string | undefined
}

export interface GmailApi {
  listMessages: (page: Page) => Promise<GmailMessageList>
  listThreads: (page: Page) => Promise<GmailThreadList>
  message: (id: string, format: MessageFormat) => Promise<GmailMessage>
  attachments: (
    messageId: string,
    attachmentIds: ReadonlyArray<string>
  ) => Promise<Array<AttachmentContent>>
  thread: (id: string, format: MessageFormat) => Promise<GmailThread>
  labels: () => Promise<Array<GmailLabel>>
  createLabel: (fields: LabelFields) => Promise<GmailLabel>
  updateLabel: (id: string, fields: LabelFields) => Promise<GmailLabel>
  deleteLabel: (id: string) => Promise<unknown>
  sendAs: () => Promise<Array<GmailSendAs>>
  draft: (id: string) => Promise<GmailDraft>
  createDraft: (outgoing: Outgoing) => Promise<GmailDraft>
  updateDraft: (id: string, outgoing: Outgoing) => Promise<GmailDraft>
  sendDraft: (id: string) => Promise<GmailMessage>
  send: (outgoing: Outgoing) => Promise<GmailMessage>
  modifyMessages: (ids: ReadonlyArray<string>, change: LabelChange) => Promise<unknown>
  modifyThread: (id: string, change: LabelChange) => Promise<unknown>
}

export class GmailApiError extends Error {
  constructor(
    readonly status: number,
    message: string
  ) {
    super(message)
  }
}
