import type { FetchQueryObject, ImapFlow, SearchObject } from "imapflow"

import type { GmailMessage, MessageFormat } from "./gmail-api.js"
import type { InboxArrival } from "./gmail-imap-inbox-position.js"
import { gmailMessageOf } from "./gmail-imap-messages.js"

export const newestFirst = async (flow: ImapFlow, query: SearchObject): Promise<Array<number>> =>
  ((await flow.search(query, { uid: true })) || []).toSorted((left, right) => right - left)

export const fetchMessages = async (
  flow: ImapFlow,
  uids: ReadonlyArray<number>,
  format: MessageFormat,
  extraLabels: ReadonlyArray<string> = []
): Promise<Array<GmailMessage>> =>
  (await fetchArrivals(flow, uids, extraLabels, format)).map((arrival) => arrival.message)

export const fetchArrivals = async (
  flow: ImapFlow,
  uids: ReadonlyArray<number>,
  extraLabels: ReadonlyArray<string> = [],
  format: MessageFormat = "metadata"
): Promise<Array<InboxArrival>> => {
  if (uids.length === 0) return []

  const fetched = await flow.fetchAll([...uids], fetchQuery(format), { uid: true })
  const inRequestedOrder = fetched.toSorted(
    (left, right) => uids.indexOf(left.uid) - uids.indexOf(right.uid)
  )
  return Promise.all(
    inRequestedOrder.map(async (message) => ({
      uid: message.uid,
      message: await gmailMessageOf(message, extraLabels)
    }))
  )
}

export const fetchThreadIds = async (
  flow: ImapFlow,
  uids: ReadonlyArray<number>
): Promise<Map<number, string>> => {
  if (uids.length === 0) return new Map()

  const fetched = await flow.fetchAll([...uids], { uid: true, threadId: true }, { uid: true })
  return new Map(fetched.map((message) => [message.uid, message.threadId ?? ""]))
}

export const searchQuery = (query: string): SearchObject => {
  if (query.trim() === "") return { all: true }

  return { gmraw: query }
}

const fetchQuery = (format: MessageFormat): FetchQueryObject => ({
  uid: true,
  flags: true,
  labels: true,
  threadId: true,
  emailId: true,
  internalDate: true,
  bodyStructure: true,
  source: format === "full" ? true : { maxLength: metadataSourceBytes }
})

const metadataSourceBytes = 64 * 1024
