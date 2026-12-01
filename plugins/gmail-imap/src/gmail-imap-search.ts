import type {
  GmailMessage,
  GmailMessageList,
  GmailThreadList,
  Page
} from "@codevisor/plugin-gmail/gmail-api"
import type { ImapFlow } from "imapflow"

import { fetchMessages, fetchThreadIds, newestFirst, searchQuery } from "./gmail-imap-fetch.js"
import { gmailIdOf } from "./gmail-imap-ids.js"
import type { ImapSession } from "./gmail-imap-session.js"

export type MessageCache = Map<string, GmailMessage>

export const listMessages = (
  session: ImapSession,
  cache: MessageCache,
  page: Page
): Promise<GmailMessageList> =>
  session.inMailbox("all", async (flow) => {
    const matching = (await newestFirst(flow, searchQuery(page.query))).filter((uid) =>
      beforeToken(uid, page.pageToken)
    )
    const uids = matching.slice(0, page.maxResults)
    const messages = await fetchMessages(flow, uids, "metadata")
    for (const message of messages) cache.set(message.id, message)
    return {
      messages: messages.map((message) => ({ id: message.id })),
      ...nextToken(matching.length > uids.length, String(uids.at(-1)))
    }
  })

export const listThreads = (session: ImapSession, page: Page): Promise<GmailThreadList> =>
  session.inMailbox("all", async (flow) => {
    const offset = Number(page.pageToken ?? 0)
    const threads = await distinctThreads(flow, page.query, offset + page.maxResults + 1)
    const pageThreads = threads.slice(offset, offset + page.maxResults)
    return {
      threads: pageThreads.map((id) => ({ id })),
      ...nextToken(threads.length > offset + page.maxResults, String(offset + page.maxResults))
    }
  })

const distinctThreads = async (
  flow: ImapFlow,
  query: string,
  wanted: number
): Promise<Array<string>> => {
  const uids = await newestFirst(flow, searchQuery(query))
  const threads = new Set<string>()
  for (let start = 0; start < uids.length && threads.size < wanted; start += threadBatch) {
    const batch = uids.slice(start, start + threadBatch)
    const threadIds = await fetchThreadIds(flow, batch)
    for (const uid of batch) threads.add(gmailIdOf(threadIds.get(uid)))
  }
  return [...threads].slice(0, wanted)
}

const beforeToken = (uid: number, pageToken: string | undefined): boolean =>
  pageToken === undefined || uid < Number(pageToken)

const nextToken = (more: boolean, token: string): { nextPageToken?: string } =>
  more ? { nextPageToken: token } : {}

const threadBatch = 100
