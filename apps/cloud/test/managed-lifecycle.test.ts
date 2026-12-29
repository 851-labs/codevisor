import {
  CHAT_KEY_HEADER,
  ManagedRunnerSetup,
  OpenSessionResponse,
  RunnerChatPromptCommand,
  RunnerChatRecovery,
  SANDBOX_STATEMENT_VERSION,
  Sandbox,
  SealedChatCommand,
  SessionDetail
} from "@codevisor/api"
import { generateDeviceKeyPair } from "@codevisor/cloud-crypto"
import { chatAddress, chatCipher, fromBase64Url } from "@codevisor/cloud-crypto/chat-cipher"
import { openForDevice, parseSealedPackage } from "@codevisor/cloud-crypto/sealed-package"
import {
  makeFakeSandboxProvider,
  type FakeMachine,
  type FakeSandboxProvider
} from "@codevisor/sandboxes/core"
import { SELF } from "cloudflare:test"
import { Schema } from "effect"
import { expect, it, onTestFinished, vi } from "vitest"
import { z } from "zod"

import { cloudApp } from "../src/app.js"
import type { CloudEnv } from "../src/env.js"
import { managerContext } from "../src/sandboxes/manager-context.js"
import { runnerAccount, type RunnerHarness } from "../src/sandboxes/runner-setup.js"
import { sandboxServices } from "../src/sandboxes/services.js"
import { sessionClient } from "./chat-command-test-support.js"
import {
  authed,
  BASE,
  connectMachine,
  disconnect,
  expectDefined,
  expireResumeGrace,
  type MachineSetup
} from "./cloud-test-support.js"
import { testEnv, userRowCounts } from "./database-test-support.js"
import { testSandboxRuntime } from "./harness/sandbox-runtime.js"
import { nextInboxItem, openInboxItem, queuedCount, signUpUser } from "./inbox-test-support.js"
import { KeyBody, parseJson, readJson, SessionUserBody } from "./json-test-support.js"

type Cloud = Awaited<ReturnType<typeof managedCloud>>
type Chat = Awaited<ReturnType<typeof openChat>>
type Host = ReturnType<typeof sandboxHost>

interface Guest {
  readonly machine: MachineSetup
  readonly setup: ManagedRunnerSetup
}

const saved = {
  id: "cloud-project",
  name: "Example",
  repoUrl: "https://github.com/octocat/Hello-World.git"
}

it.each([
  { harnessId: "codex", wake: "same" },
  { harnessId: "claude-code", wake: "replacement" }
] as const)(
  "continues a Cloud-only $harnessId chat on the $wake machine after a pause",
  { timeout: 30_000 },
  async ({ harnessId, wake }) => {
    const cloud = await managedCloud(harnessId)
    const { original, token } = cloud
    const chat = await openChat(cloud)
    const assignment = await expectAccess(original, chat)
    const first = { promptId: crypto.randomUUID(), text: "Remember PEAR-62" }
    const accepted = await sessionCall(original, chat.id, "prompt", {
      messageId: first.promptId,
      text: first.text
    })
    expect(accepted).toMatchObject({ accepted: true, sessionId: chat.id, delivered: "sent" })
    expect(await receivePrompt(original, chat.id)).toMatchObject({
      ...first,
      assignmentId: assignment
    })
    await reply(original, chat.id, "Recorded PEAR-62")

    await cloud.pause()
    await expectAccessDenied(original, chat, 403)
    const other = await signUpUser()
    const request = { text: "Not my chat", promptId: crypto.randomUUID() }
    expect((await postPrompt(other, chat, request)).status).toBe(404)
    expect(await queuedCount(token, original.machine.deviceId)).toBe(0)
    const next = await sendWhilePaused(token, chat, "Which code did I give you?", "sent")
    const last = await sendWhilePaused(token, chat, "Explain it", "queued")
    expect(await queuedCount(token, original.machine.deviceId)).toBe(1)
    await cloud.changeDefault()

    const awake = await cloud.wake(wake)
    const assignmentId = await expectAccess(awake, chat)
    if (wake === "replacement") {
      expect(awake.machine.deviceId).not.toBe(original.machine.deviceId)
      expect(awake.setup).toMatchObject({
        chatKey: chat.key,
        projectId: chat.identity.projectId,
        accountId: original.setup.accountId,
        harnessId
      })
      expect(assignmentId).not.toBe(assignment)
      await expectAccessDenied(original, chat, 401)
    } else {
      expect(awake.machine.deviceId).toBe(original.machine.deviceId)
      expect(assignmentId).toBe(assignment)
    }

    expect(await queuedCount(token, awake.machine.deviceId)).toBe(1)
    expect(await receivePrompt(awake, chat.id)).toMatchObject({
      assignmentId,
      promptId: next.promptId,
      text: expect.stringContaining(next.text)
    })
    const context = await recovery(awake, chat.id, next.promptId)
    expect(context.start).toMatchObject({ commandId: assignmentId, harnessId })
    expect(context.recap).toContain("Remember PEAR-62")
    expect(context.recap).toContain("Recorded PEAR-62")
    expect(context.recap).not.toContain(last.text)
    await reply(awake, chat.id, "PEAR-62")
    expect(await receivePrompt(awake, chat.id)).toMatchObject({ ...last, assignmentId })
    await reply(awake, chat.id, "It was the original code.")

    const detail = Schema.decodeUnknownSync(SessionDetail)(
      await sessionCall(awake, chat.id, "detail")
    )
    const recovered = {
      ...chat.identity,
      agentSessionId: chat.id,
      serverId: awake.machine.deviceId
    }
    expect(detail.session).toMatchObject(recovered)
    expect(await sessionCall(awake, chat.identity.projectId, "navigation")).toMatchObject([
      recovered
    ])
    expect(detail.promptQueue).toEqual([])
    const prompts = detail.conversation.filter((item) => item.role === "user")
    expect(prompts.map((item) => item.messageId)).toEqual([
      first.promptId,
      next.promptId,
      last.promptId
    ])
    await disconnect(token, awake.machine.socket, "all prompts acknowledged")
    expect(await queuedCount(token, awake.machine.deviceId)).toBe(0)
  }
)

const managedCloud = async (harnessId: RunnerHarness) => {
  const token = await signUpUser()
  const session = await SELF.fetch(BASE + "/api/auth/get-session", { headers: authed(token) })
  const { user } = expectDefined(await readJson(session, SessionUserBody))
  const host = sandboxHost(token)
  const { env } = host
  const services = sandboxServices(env)
  const { deps } = managerContext(env, services, user.id)
  const { environment, records } = deps
  await host.put("/api/sandbox-consent", { statementVersion: SANDBOX_STATEMENT_VERSION })
  await host.put("/api/sandbox-environment/projects", { projects: [saved] })
  const signIn = await saveSignIn(host, harnessId, "original")
  const profileId = await createProfile(host)
  expect(await userRowCounts(user.id)).toMatchObject({ apikey: 0 })
  expect(await services.store.devices(user.id)).toEqual([])

  const create = await host.post("/api/sandboxes", {
    projectId: saved.id,
    profileId,
    defersWorkspace: true,
    harnessId
  })
  expect(create.status).toBe(201)
  const { id } = Schema.decodeUnknownSync(Sandbox)(await create.json())
  const ready = await records.existing(id)
  expect(ready.error).toBeUndefined()
  const original = host.guest()
  expect(ready).toMatchObject({ state: "ready", deviceId: original.machine.deviceId })
  expect(original.setup).toMatchObject({
    projectId: ready.remoteProjectId,
    repoUrl: saved.repoUrl,
    accountId: signIn.id,
    harnessId
  })
  const change = async (action: string, body: unknown = {}) => {
    const response = await host.post(`/api/sandboxes/${id}/${action}`, body)
    expect(response.status).toBe(200)
    return records.existing(id)
  }
  const pause = async () => {
    expect(await change("pause")).toMatchObject({ power: "paused" })
    await disconnect(token, original.machine.socket, "paused")
    await expireResumeGrace(token)
  }
  const wake = async (mode: "same" | "replacement") => {
    if (mode === "replacement") await host.provider.destroy(expectDefined(ready.providerMachineId))
    const current = await change("wake")
    expect(current.error).toBeUndefined()
    expect(current.power).toBeUndefined()
    expect(current).toMatchObject({ state: "ready", deviceId: host.guest().machine.deviceId })
    return host.guest()
  }
  const claim = (workspaceId: string) => change("workspace", { workspaceId })
  const changeDefault = async () => {
    const next = await saveSignIn(host, harnessId, "another")
    expect(next.id).not.toBe(signIn.id)
    const selected = expectDefined(await runnerAccount(environment, harnessId))
    expect(selected.accountId).toBe(next.id)
  }
  return { token, harnessId, original, pause, wake, claim, changeDefault }
}

const identified = z.object({ id: z.string().min(1) })

const saveSignIn = async (host: Host, harnessId: RunnerHarness, subject: string) => {
  const response = await host.put("/api/sandbox-environment/sign-ins/" + harnessId, {
    subject,
    ...(harnessId === "codex" && { organizationId: "org" }),
    accessToken: subject + "-token",
    refreshToken: "cloud-only",
    expiresAt: Date.now() + 3_600_000
  })
  return readJson(response, identified)
}

const createProfile = async (host: Host) => {
  const provider = "daytona"
  const added = await host.post("/api/sandbox-accounts", {
    provider,
    values: { apiKey: "test-key" }
  })
  const { id: accountId } = await readJson(added, identified)
  const created = await host.post("/api/sandbox-profiles", {
    provider,
    accountId,
    name: "Small",
    values: {}
  })
  return (await readJson(created, identified)).id
}

const json = (body: unknown, headers: Record<string, string>) => ({
  headers: { ...headers, "content-type": "application/json" },
  body: JSON.stringify(body)
})

const sandboxHost = (token: string) => {
  const version = "0.1.121"
  const feed = vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
    const url = new Request(input).url
    if (url !== "https://updates.codevisor.dev/server/stable.json")
      throw new Error("Unexpected network request: " + url)
    return Response.json({
      version,
      runnerProtocol: 1,
      managedServer: true,
      runnerArchiveBaseURL: "https://updates.codevisor.dev/updates/v" + version
    })
  })
  onTestFinished(() => feed.mockRestore())
  const pending: Array<Promise<unknown>> = []
  const settle = async () => {
    while (pending.length) await Promise.all(pending.splice(0))
  }
  let current: Guest | undefined
  const installations = new WeakMap<FakeMachine, Guest>()
  const provider: FakeSandboxProvider = makeFakeSandboxProvider({
    id: "daytona",
    pauses: "in-place",
    onExec: async (vm, request) => {
      const machine = expectDefined(provider.machines.get(vm))
      const installed = installations.get(machine)
      if (request.stdin) {
        current = await join(token, request.stdin)
        installations.set(machine, current)
      } else if (installed) {
        const { deviceId, apiKey, keys } = installed.machine
        const connected = await connectMachine(token, "Sandbox", deviceId, { apiKey, keys })
        current = { ...installed, machine: connected }
      }
      return { exitCode: 0, stdout: "", stderr: "" }
    }
  })
  onTestFinished(async () => {
    await settle()
    const socket = current?.machine.socket
    if (socket?.readyState === WebSocket.OPEN) socket.close()
  })
  const env: CloudEnv = {
    ...testEnv(),
    sandboxRuntime: {
      ...testSandboxRuntime,
      adapters: [{ definition: provider.definition, connect: () => provider }],
      detach: (work) => pending.push(work),
      clock: {
        now: () => Date.now(),
        sleep: async (ms) => {
          vi.setSystemTime(Date.now() + ms)
        }
      }
    }
  }
  const request = (method: string) => async (path: string, body: unknown) => {
    const init = { method, ...json(body, authed(token)) }
    const response = await cloudApp.request(BASE + path, init, env)
    await settle()
    expect(response.ok, path).toBe(true)
    return response
  }
  return {
    env,
    provider,
    put: request("PUT"),
    post: request("POST"),
    guest: () => expectDefined(current)
  }
}

const enrollment = z.object({ sandboxId: z.string(), inviteCode: z.string(), name: z.string() })

const join = async (token: string, input: string): Promise<Guest> => {
  const { sandboxId, inviteCode, name } = parseJson(input, enrollment)
  const deviceId = crypto.randomUUID()
  const keys = generateDeviceKeyPair()
  const redeem = await SELF.fetch(BASE + "/api/machine/invites/redeem", {
    method: "POST",
    ...json({ name, deviceId, publicKey: keys.publicKey, token: inviteCode.split(".")[2] }, {})
  })
  expect(redeem.status).toBe(200)
  const { key: apiKey } = await readJson(redeem, KeyBody)
  const setupResponse = await SELF.fetch(
    `${BASE}/api/machine/sandboxes/${sandboxId}/runner-setup`,
    {
      method: "POST",
      headers: { "x-api-key": apiKey }
    }
  )
  expect(setupResponse.status).toBe(200)
  const setup = await setupResponse.json()
  if (!Schema.is(ManagedRunnerSetup)(setup)) throw new Error("Invalid managed setup")
  const machine = await connectMachine(token, name, deviceId, { apiKey, keys })
  return { machine, setup }
}

const openChat = async (cloud: Cloud) => {
  const guest = cloud.original
  const { session, project, id } = sessionClient(guest.machine)
  const projectId = guest.setup.projectId
  const identity = { id, projectId, workspaceId: session.workspaceId, harnessId: cloud.harnessId }
  await cloud.claim(session.workspaceId)
  const opened = Schema.decodeUnknownSync(OpenSessionResponse)(
    await sessionCall(guest, id, "open", {
      session: { ...session, ...identity },
      project: { ...project, id: projectId }
    })
  )
  expect(opened.session).toMatchObject(identity)
  expect(opened.transcript.items).toEqual([])
  return { id, identity, key: guest.setup.chatKey }
}

const sessionCall = async (guest: Guest, id: string, route: string, body?: unknown) => {
  const response = await sessionClient(guest.machine, id).request(route, body, guest.setup.chatKey)
  return openResponse(
    guest,
    response,
    chatAddress(id, "session", `/api/machine/sessions/${id}/${route}`)
  )
}

const tokenFor = (guest: Guest) =>
  SELF.fetch(`${BASE}/api/machine/sandbox-credentials/${guest.setup.credentialId}/token`, {
    method: "POST",
    ...json({}, { "x-api-key": guest.machine.apiKey })
  })

const expectAccessDenied = async (guest: Guest, chat: Chat, status: 401 | 403) => {
  expect((await tokenFor(guest)).status).toBe(status)
  const client = sessionClient(guest.machine, chat.id)
  expect((await client.request("agent-access", {}, chat.key)).status).toBe(status)
}

const expectAccess = async (guest: Guest, chat: Chat) => {
  const response = await tokenFor(guest)
  expect(response.status).toBe(200)
  const token = await response.json()
  expect(token).toMatchObject({ harnessId: chat.identity.harnessId, accessToken: "original-token" })
  expect(token).not.toHaveProperty("refreshToken")
  const access = await sessionCall(guest, chat.id, "agent-access", {})
  expect(access).toMatchObject({ harnessId: chat.identity.harnessId })
  if (chat.identity.harnessId === "claude-code")
    expect(access).toMatchObject({
      accountId: guest.setup.accountId,
      accessToken: "original-token"
    })
  return z.object({ assignmentId: z.uuid() }).parse(access).assignmentId
}

const postPrompt = (token: string, chat: Chat, prompt: unknown) =>
  SELF.fetch(`${BASE}/api/chats/${chat.id}/prompts`, {
    method: "POST",
    ...json(prompt, { ...authed(token), [CHAT_KEY_HEADER]: chat.key })
  })

const sendWhilePaused = async (
  token: string,
  chat: Chat,
  text: string,
  delivered: "sent" | "queued"
) => {
  const prompt = { promptId: crypto.randomUUID(), text }
  const response = await postPrompt(token, chat, prompt)
  expect(response.status).toBe(202)
  expect(await response.json()).toMatchObject({ promptId: prompt.promptId, delivered })
  return prompt
}

const receivePrompt = async ({ machine, setup }: Guest, id: string) => {
  const frame = await nextInboxItem(machine.reader)
  expect(frame.kind).toBe("chat-command")
  const envelope = Schema.decodeUnknownSync(SealedChatCommand)(openInboxItem(machine, frame))
  expect(envelope.chatId).toBe(id)
  if (envelope.sealedKey) {
    const sealed = parseSealedPackage(envelope.sealedKey)
    const bytes = openForDevice(machine.keys.secretKey, machine.deviceId, sealed.sender, sealed)
    expect(JSON.parse(new TextDecoder().decode(bytes))).toEqual({ chatId: id, key: setup.chatKey })
  }
  const cipher = await chatCipher(fromBase64Url(setup.chatKey))
  const opened = await cipher.open(chatAddress(id, "command"), envelope.sealed)
  const command = Schema.decodeUnknownSync(RunnerChatPromptCommand)(JSON.parse(opened))
  machine.socket.send(JSON.stringify({ t: "inbox-ack", itemIds: [frame.itemId] }))
  return command
}

const chatHeaders = (guest: Guest) => ({
  "x-api-key": guest.machine.apiKey,
  [CHAT_KEY_HEADER]: guest.setup.chatKey
})

const openResponse = async (
  guest: Guest,
  response: Response,
  address: string
): Promise<unknown> => {
  expect(response.status).toBe(200)
  const { sealed } = await readJson(response, z.object({ sealed: z.string() }))
  const cipher = await chatCipher(fromBase64Url(guest.setup.chatKey))
  return JSON.parse(await cipher.open(address, sealed))
}

const recovery = async (guest: Guest, id: string, promptId: string) => {
  const response = await SELF.fetch(`${BASE}/api/machine/chats/${id}/recovery/${promptId}`, {
    headers: chatHeaders(guest)
  })
  const payload = await openResponse(guest, response, chatAddress(id, "recovery", promptId))
  return Schema.decodeUnknownSync(RunnerChatRecovery)(payload)
}

const reply = async (guest: Guest, id: string, text: string) => {
  const turnId = crypto.randomUUID()
  const events = [
    { seq: 1, kind: "session.updated", payload: { turnState: "started", turnId } },
    {
      seq: 2,
      kind: "session.output",
      payload: { sessionUpdate: "agent_message_chunk", content: { type: "text", text } }
    },
    {
      seq: 3,
      kind: "session.updated",
      payload: { turnState: "ended", turnId, stopReason: "end_turn" }
    }
  ]
  const response = await SELF.fetch(`${BASE}/api/machine/chats/${id}/events`, {
    method: "POST",
    ...json({ journal: turnId, after: 0, events }, chatHeaders(guest))
  })
  expect(response.status).toBe(200)
  expect(await response.json()).toEqual({ through: events.length })
}
