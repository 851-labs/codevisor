import { SANDBOX_STATEMENT_VERSION } from "@codevisor/api"
import { runnerWorkspace, sandboxRecord } from "@codevisor/cloud-db/schema"
import { sealSharedCredential } from "@codevisor/harness-manager/sign-ins"
import { SELF } from "cloudflare:test"
import { expect, onTestFinished } from "vitest"
import { z } from "zod"

import { verifyMachineKey } from "../src/machine-keys.js"
import type { RunnerHarness } from "../src/sandboxes/runner-setup.js"
import { sessionClient } from "./chat-command-test-support.js"
import {
  authed,
  BASE,
  connectMachine,
  disconnect,
  type MachineSetup
} from "./cloud-test-support.js"
import { testDb, testEnv } from "./database-test-support.js"
import { signUpUser } from "./inbox-test-support.js"

export const agent = z.object({ agentId: z.uuid() })
export const start = {
  action: "start",
  prompt: "Review this change",
  title: "Review",
  checkout: "shared"
}

interface SignIn {
  readonly harnessId?: RunnerHarness
  readonly account?: string
  readonly accessToken?: string
  readonly createdAt?: number
  readonly credentialHarness?: RunnerHarness
}

interface RunnerPin {
  readonly harnessId?: RunnerHarness
  readonly accountId: string
}

const legacyRunner = { accountId: "codex-account" }

export const setupRunnerAgents = async (pin: RunnerPin = legacyRunner) => {
  const token = await signUpUser()
  const machine = await connectMachine(token, "runner")
  onTestFinished(() => disconnect(token, machine.socket, "finished"))
  const client = sessionClient(machine)
  const session = { ...client.session, harnessId: pin.harnessId ?? "codex" }
  const parent = { ...client, session }
  const { project } = parent
  const workspaceId = session.workspaceId
  const assignment = await assignWorkspace(machine, workspaceId, project.id, pin)
  await parent.call("open", { session, project })
  await put("/api/sandbox-consent", { statementVersion: SANDBOX_STATEMENT_VERSION }, authed(token))

  const signIn = (options: SignIn = {}) => shareSignIn(token, options)
  const saveClaudeKey = (apiKey: string) =>
    put("/api/sandbox-environment/sign-ins/claude-code", { apiKey }, authed(token))
  return { parent, machine, signIn, saveClaudeKey, workspaceId, token, assignment }
}

export const assignWorkspace = async (
  machine: MachineSetup,
  workspaceId: string,
  projectId: string,
  pin: RunnerPin = legacyRunner
) => {
  const owner = await verifyMachineKey(testEnv(), machine.apiKey)
  const userId = owner!.userId
  const sandboxId = crypto.randomUUID()
  const record = {
    id: sandboxId,
    deviceId: machine.deviceId,
    name: "demo",
    state: "ready",
    provider: "daytona",
    projectId: "source",
    createdAt: "2026-01-01T00:00:00Z",
    createdOn: "codevisor-cloud",
    workspaceId,
    runner: { projectId, ...pin, archiveBase: "base" }
  }
  await testDb()
    .insert(sandboxRecord)
    .values({ userId, id: sandboxId, updatedAt: Date.now(), record: JSON.stringify(record) })
  await testDb()
    .insert(runnerWorkspace)
    .values({ userId, id: workspaceId, sandboxId, keyVersion: 1, sealed: "unused" })
  return { userId, record }
}

const shareSignIn = async (
  token: string,
  {
    harnessId = "claude-code",
    account = "shared-claude",
    accessToken = "short-lived",
    createdAt = 1,
    credentialHarness = harnessId
  }: SignIn
) => {
  const mac = await connectMachine(token, "mac")
  onTestFinished(() => disconnect(token, mac.socket, "finished"))
  const headers = { "x-api-key": mac.apiKey }
  const credential = { id: crypto.randomUUID(), key: "a".repeat(43) }
  const sealed = sealSharedCredential(credential, {
    harnessId: credentialHarness,
    ...(credentialHarness === "codex" && { organizationId: "org", planType: "team" }),
    subject: "tester",
    accessToken,
    refreshToken: "private",
    expiresAt: Date.now() + 3_600_000,
    ownership: "managed"
  })
  const seeded = await SELF.fetch(BASE + "/api/machine/credentials/" + credential.id, {
    method: "POST",
    headers: { ...headers, "content-type": "application/json" },
    body: JSON.stringify({ action: "seed", sealed })
  })
  expect(seeded.ok).toBe(true)

  const entry = {
    key: account,
    value: { id: account, harnessId, label: harnessId, createdAt, credential },
    timestamp: { wallMs: 1, counter: 0, deviceId: mac.deviceId }
  }
  await put(
    "/api/sandbox-environment/namespaces/harness-shared-accounts",
    { entries: [entry] },
    headers
  )
}

const put = async (path: string, body: unknown, headers: Record<string, string>) => {
  const response = await SELF.fetch(BASE + path, {
    method: "PUT",
    headers: { ...headers, "content-type": "application/json" },
    body: JSON.stringify(body)
  })
  expect(response.ok).toBe(true)
}
