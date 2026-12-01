import { GmailApiError } from "@codevisor/plugin-gmail/gmail-api"
import { gmailEventTypes } from "@codevisor/plugin-gmail/gmail-event-catalog"
import { runGmailTool } from "@codevisor/plugin-gmail/gmail-tools"
import {
  accountCheckRequest,
  type Clock,
  errorResult,
  eventsExtension,
  eventsPollRequest,
  eventsStreamRequest,
  eventTypeNamed,
  forbiddenError,
  registerEventTypes,
  registerResources,
  registerSkills,
  skillCatalog,
  skillsExtension,
  systemClock,
  unsupportedDeliveryError
} from "@codevisor/plugin-kit"
import { ProtocolError, Server } from "@modelcontextprotocol/server"

import {
  gmailImapAccount,
  type GmailImapAccount,
  missingGmailAccount,
  rejectedAppPassword
} from "./gmail-imap-account.js"
import { gmailImapApi } from "./gmail-imap-api.js"
import { checkGmailAccount } from "./gmail-imap-check.js"
import { gmailHosts, type GmailHosts } from "./gmail-imap-hosts.js"
import { createGmailImapPush, type GmailImapPush } from "./gmail-imap-push.js"
import { imapSession } from "./gmail-imap-session.js"
import { gmailImapSkill } from "./gmail-imap-skill.js"
import { smtpSender } from "./gmail-imap-smtp.js"
import { gmailImapTools } from "./gmail-imap-tool-catalog.js"

export interface GmailImapServerOptions {
  hosts?: GmailHosts
  clock?: Clock
  pause?: (ms: number) => Promise<void>
}

export const gmailImapCapabilities = {
  tools: {},
  resources: {},
  extensions: {
    [eventsExtension]: { listChanged: false },
    [skillsExtension]: {}
  }
}

export const createGmailImapServer = (options: GmailImapServerOptions = {}): Server => {
  const hosts = options.hosts ?? gmailHosts
  const server = new Server(
    { name: "gmail-imap", version: "1.0.0" },
    { capabilities: gmailImapCapabilities }
  )

  registerTools(server, hosts, options.pause ?? wait)
  registerEvents(server, createGmailImapPush(hosts.imap, options.clock ?? systemClock))
  server.setRequestHandler(accountCheckRequest.method, accountCheckRequest, (_params, ctx) =>
    checkGmailAccount(hosts.imap, ctx.mcpReq._meta)
  )
  registerResources(server, skills.resources)
  registerSkills(server, skills)
  return server
}

const registerTools = (
  server: Server,
  hosts: GmailHosts,
  pause: (ms: number) => Promise<void>
): void => {
  server.setRequestHandler("tools/list", () => ({ tools: [...gmailImapTools] }))
  server.setRequestHandler("tools/call", async (request, ctx) => {
    const account = gmailImapAccount(ctx.mcpReq._meta)
    if (account === undefined) return errorResult(missingGmailAccount)

    const session = imapSession(hosts.imap, account)
    const sendMail = smtpSender(hosts.smtp, account)
    const api = gmailImapApi({ account, session, sendMail, pause })
    return runGmailTool(request.params.name, request.params.arguments ?? {}, { api }).finally(() =>
      session.close()
    )
  })
}

const registerEvents = (server: Server, push: GmailImapPush): void => {
  registerEventTypes(server, gmailEventTypes)
  server.setRequestHandler(eventsPollRequest.method, eventsPollRequest, (params) => {
    eventTypeNamed(gmailEventTypes, params.name)
    throw unsupportedDeliveryError("poll")
  })
  server.setRequestHandler(eventsStreamRequest.method, eventsStreamRequest, (params, ctx) => {
    eventTypeNamed(gmailEventTypes, params.name)
    return push.open(params, requireAccount(ctx.mcpReq._meta), ctx).catch(rethrowAsProtocolError)
  })
}

const requireAccount = (meta: Record<string, unknown> | undefined): GmailImapAccount => {
  const account = gmailImapAccount(meta)
  if (account === undefined) throw forbiddenError(missingGmailAccount)

  return account
}

const rethrowAsProtocolError = (error: unknown): never => {
  if (!(error instanceof GmailApiError)) throw error
  if (error.status === unauthorized) throw forbiddenError(rejectedAppPassword)

  throw new ProtocolError(upstreamErrorCode, "UpstreamError", {
    status: error.status,
    reason: error.message
  })
}

const wait = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))

const unauthorized = 401
const upstreamErrorCode = -32603

const skills = skillCatalog([gmailImapSkill])
