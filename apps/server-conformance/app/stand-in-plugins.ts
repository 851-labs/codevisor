import { createHash, randomUUID } from "node:crypto"
import { cpSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs"
import { createServer, type IncomingMessage, type ServerResponse } from "node:http"
import { tmpdir } from "node:os"
import { join } from "node:path"

import {
  coordinateCredential,
  decode,
  McpServer,
  CredentialCommand,
  type CredentialRecord,
  type PluginAccountSpec
} from "@codevisor/api"
import { jsonRequest, tempDirs } from "@codevisor/server/src/test-support.js"
import { expect, onTestFinished, vi } from "vitest"

import { makePluginCatalog } from "./plugin-catalog.js"
import { portOf, shaped } from "./reading.js"
import { openCloud, SESSION_TOKEN, type AnswerCloud } from "./stand-in-cloud.js"
import { setForTest } from "./stand-in-server.js"
import { PATIENCE, startMachine, type MachineOptions } from "./tool-machine.js"

export const MAILBOX = "test.example/mailbox"

export interface PluginMeta {
  readonly accounts?: PluginAccountSpec
  readonly [name: string]: unknown
}

const mailboxProgram = join(import.meta.dirname, "stand-ins/mailbox.mjs")

export const catalogWith = (meta: PluginMeta, more: Readonly<Record<string, object>> = {}) => {
  const root = mkdtempSync(join(tmpdir(), "cvs-plugins-"))
  tempDirs.push(root)
  writeCatalog(join(root, "plugins"), meta, more)
  return makePluginCatalog({
    dev: false,
    execPath: process.execPath,
    moduleDirectory: join(root, "packages/plugins/dist/catalog")
  })
}

export const writeCatalog = (
  plugins: string,
  meta: PluginMeta,
  more: Readonly<Record<string, object>> = {}
): void => {
  const write = (folder: string, server: object): void => {
    mkdirSync(join(plugins, folder), { recursive: true })
    writeFileSync(join(plugins, folder, "server.json"), JSON.stringify(server))
  }
  write("mailbox", {
    name: MAILBOX,
    title: "Mailbox",
    description: "Reads the stand-in mailbox",
    version: "1.0.0",
    _meta: {
      "dev.codevisor/plugin": { bundled: "mailbox", entry: "mailbox.mjs", ageRating: 9, ...meta }
    }
  })
  cpSync(mailboxProgram, join(plugins, "mailbox/mailbox.mjs"))
  for (const [folder, server] of Object.entries(more)) write(folder, server)
  writeFileSync(join(plugins, "popular.json"), JSON.stringify({ servers: [] }))
}

export const fieldAccounts: PluginAccountSpec = {
  label: "Mailbox",
  fields: [
    { key: "name", label: "Mailbox name", type: "string", required: true },
    { key: "token", label: "Token", type: "secret", required: true }
  ]
}

export const startPluginMachine = async (meta: PluginMeta, options: MachineOptions = {}) => {
  const machine = await startMachine({
    ...options,
    services: { pluginCatalog: catalogWith(meta), ...options.services }
  })
  const installed = await machine.post(
    `/v1/plugins/catalog/${encodeURIComponent(MAILBOX)}/install`,
    {}
  )
  const plugin = decode(McpServer)(installed.body)
  await vi.waitFor(async () => {
    const listed = shaped<
      ReadonlyArray<{
        id: string
        connectionState: string
      }>
    >(await machine.get("/v1/mcps"))
    expect(listed.find(({ id }) => id === plugin.id)?.connectionState).toBe("connected")
  }, PATIENCE)
  const accounts = `/v1/plugins/${plugin.id}/accounts`
  const remove = (path: string) => jsonRequest(machine.server, path, { method: "DELETE" })
  return { ...machine, plugin, accounts, remove }
}

export type PluginMachine = Awaited<ReturnType<typeof startPluginMachine>>

export const joinCloud = async (
  machine: Pick<PluginMachine, "post">,
  answers: ReadonlyArray<AnswerCloud> = []
) => {
  const cloud = await openCloud()
  cloud.answers.push(credentialKeeper(), ...answers)
  const joined = await machine.post("/v1/cloud/connect", {
    serverUrl: cloud.url,
    sessionToken: SESSION_TOKEN
  })
  expect(joined.status).toBe(200)
  const { deviceId } = shaped<{ deviceId: string }>(joined.body)
  await cloud.waitForLine(deviceId)
  return { cloud, deviceId }
}

export const joinsCloud = (): void => setForTest("BLOOD_SERVER_JOINS_CLOUD", "1")

const credentialKeeper = (): AnswerCloud => {
  const records = new Map<string, CredentialRecord | undefined>()
  return ({ method, path, body }) => {
    const id = /^\/api\/machine\/credentials\/(.+)$/.exec(path)?.[1]
    if (method !== "POST" || id === undefined) return undefined
    const { record, result } = coordinateCredential(
      records.get(id),
      decode(CredentialCommand)(body),
      "machine",
      Date.now()
    )
    records.set(id, record)
    return { value: result, headers: { "x-codevisor-account": "account-1" } }
  }
}

export const inboxKeeper = () => {
  const inboxes = new Map<
    string,
    { readonly target: Record<string, unknown>; readonly url: string }
  >()
  const listening = new Set<string>()
  const routed: Array<{ readonly route: string; readonly body: object }> = []
  const answer: AnswerCloud = ({ method, path, body }) => {
    const { pathname, searchParams } = new URL(path, "http://cloud")
    const [inbox, rest, route] = pathname.slice("/api/machine/inboxes/".length).split("/")
    if (!pathname.startsWith("/api/machine/inboxes")) return undefined
    const known = (target: Record<string, unknown>) =>
      [...inboxes].find(([, one]) => JSON.stringify(one.target) === JSON.stringify(target))
    if (pathname === "/api/machine/inboxes") {
      const found = known(method === "GET" ? Object.fromEntries(searchParams) : body)
      if (found !== undefined) return { value: { id: found[0], url: found[1].url } }
      if (method === "GET") return { status: 404, value: { error: "No such inbox" } }
      const id = `inbox-${inboxes.size + 1}`
      const url = `https://in.example/i/${id}`
      inboxes.set(id, { target: body, url })
      return { value: { id, url } }
    }
    if (rest === "devices" && method === "PUT") listening.add(inbox ?? "")
    if (rest === "devices" && method === "DELETE") listening.delete(inbox ?? "")
    if (rest === undefined && method === "DELETE") inboxes.delete(inbox ?? "")
    if (rest !== "routes") return { value: {} }
    routed.push({ route: route ?? "", body })
    return { value: { config: { topic: `topics/${route}`, size: 3 } } }
  }
  return { answer, inboxes, listening, routed }
}

const sendJson = (response: ServerResponse, status: number, value: unknown): void => {
  response.writeHead(status, { "content-type": "application/json" })
  response.end(JSON.stringify(value))
}

export const openProvider = async () => {
  const codes = new Map<string, URLSearchParams>()
  const forms: Array<Record<string, string>> = []
  const http = createServer((request, response) => {
    void (async () => {
      const form = Object.fromEntries(new URLSearchParams(await textOf(request)))
      if (request.url === "/token") {
        forms.push(form)
        const asked = codes.get(form["code"] ?? "")
        codes.delete(form["code"] ?? "")
        const challenge = createHash("sha256")
          .update(form["code_verifier"] ?? "")
          .digest("base64url")
        if (asked?.get("code_challenge") !== challenge)
          return sendJson(response, 400, { error: "invalid_grant" })
        const tokens = {
          access_token: `access-${forms.length}`,
          refresh_token: "refresh-1",
          token_type: "bearer"
        }
        return sendJson(response, 200, { ...tokens, expires_in: 3600, scope: "mail.read openid" })
      }
      if (request.headers.authorization?.startsWith("Bearer access-") !== true)
        return sendJson(response, 401, {})
      sendJson(response, 200, { person: { email: "dana@example.com" }, team: "T1" })
    })()
  })
  await new Promise<void>((resolve) => http.listen(0, "127.0.0.1", resolve))
  onTestFinished(() => void http.close())
  const url = `http://127.0.0.1:${portOf(http)}`
  const accounts: PluginAccountSpec = {
    label: "Mailbox",
    fields: [
      { key: "clientId", label: "OAuth client ID", type: "string", required: true },
      { key: "clientSecret", label: "OAuth client secret", type: "secret", required: true }
    ],
    oauth: {
      provider: "mailbox",
      authorizeUrl: `${url}/authorize`,
      tokenUrl: `${url}/token`,
      scopes: ["mail.read", "openid"],
      client: "byo",
      authorizeParams: { access_type: "offline", prompt: "consent" },
      userinfoUrl: `${url}/me`,
      identityField: "person.email",
      routeKeyField: "team"
    }
  }
  const approve = (authorizationUrl: string): URLSearchParams => {
    const asked = new URL(authorizationUrl).searchParams
    const code = `code-${randomUUID()}`
    codes.set(code, asked)
    return new URLSearchParams({ state: asked.get("state") ?? "", code })
  }
  return { url, forms, accounts, approve }
}

const textOf = async (request: IncomingMessage): Promise<string> => {
  const parts: Array<Buffer> = []
  for await (const part of request) parts.push(Buffer.from(part))
  return Buffer.concat(parts).toString()
}
