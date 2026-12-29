import { isDeepStrictEqual } from "node:util"

import {
  isCloudHostedSandboxProvider,
  SHARED_ACCOUNTS_NAMESPACE,
  type ManagedRunnerSetup
} from "@codevisor/api"
import { toBase64Url } from "@codevisor/cloud-crypto"
import {
  selectedSharedAccount,
  sharedOAuthIdentity,
  type SharedTokenBundle
} from "@codevisor/harness-manager/sign-ins"
import {
  installRunnerRequest,
  joinRunnerRequest,
  type SandboxProvider
} from "@codevisor/sandboxes/core"
import { z } from "zod"

import type { MachineEnvironment } from "./environment.js"
import { SandboxFailure } from "./errors.js"
import type { ManagerDeps, RecordWriter } from "./manager-deps.js"
import type { StoredSandbox } from "./records.js"
import { stepper } from "./setup-steps.js"

export const runnerHarness = z.enum(["claude-code", "codex"])
export type RunnerHarness = z.infer<typeof runnerHarness>
export const runnerNames = { "claude-code": "Claude Code", codex: "Codex" }
export const cloudHarnessDefault = { enabled: true, installed: true, uninstall: false } as const

export const pinnedRunnerHarness = (sandbox: StoredSandbox): RunnerHarness => {
  const harness = runnerHarness.safeParse(sandbox.runner?.harnessId ?? "codex")
  if (!harness.success) throw new SandboxFailure(403, "Unsupported sandbox harness")
  return harness.data
}

export const runnerAccount = async (
  environment: MachineEnvironment,
  harnessId: RunnerHarness,
  pinned?: string
) => {
  const entries = await environment.entries(SHARED_ACCOUNTS_NAMESPACE)
  const account = selectedSharedAccount(entries, harnessId, pinned)
  if (!account?.credential || !("key" in account.credential)) return undefined
  return { accountId: account.id, credential: account.credential }
}

const githubRepo = (url: string) =>
  /^https:\/\/github\.com\/[a-z0-9_.-]+\/[a-z0-9_.-]+\/?$/i.test(url) &&
  !url.split("/").some((part) => part === "." || part === "..")

export const runnerGitToken = async (environment: MachineEnvironment, repoUrl?: string) => {
  if (!repoUrl) return undefined
  if (!githubRepo(repoUrl)) throw new SandboxFailure(400, "Unsupported runner repository")

  const signIns = await environment.gitSignIns()
  const token = signIns.find((entry) => entry.host.toLowerCase() === "github.com")?.token
  if (token && /^[!-~]+$/.test(token)) return token
  return undefined
}

export const runnerCredential = async (
  environment: MachineEnvironment,
  accountId: string,
  credentialId: string,
  harnessId: RunnerHarness = "codex"
) => {
  const account = await runnerAccount(environment, harnessId, accountId)
  if (!account || account.credential.id !== credentialId)
    throw new SandboxFailure(403, "That sign-in isn't assigned to this runner")
  return account.credential
}

export const validateRunnerToken = (harnessId: RunnerHarness, accountId: string) => {
  const derivedId = /^shared-[a-f0-9]{32}$/.test(accountId)
  return (bundle: SharedTokenBundle) => {
    const wrongAccount = derivedId && sharedOAuthIdentity(bundle) !== accountId
    if (bundle.harnessId !== harnessId || wrongAccount)
      throw new SandboxFailure(403, `Reconnect ${runnerNames[harnessId]} in Codevisor`)
  }
}

export const runnerHost = (sandbox: StoredSandbox, platform: unknown) =>
  platform === "linux" &&
  sandbox.createdOn === "codevisor-cloud" &&
  isCloudHostedSandboxProvider(sandbox.provider)

export const runnerPlan = (
  sandbox: StoredSandbox,
  platform: unknown,
  provider: SandboxProvider
) => {
  if (sandbox.runner) {
    if (!runnerHost(sandbox, platform)) throw new Error("The sandbox runner is unavailable")
    return "pinned"
  }
  const eligible =
    provider.ephemeralInstallDir === undefined &&
    runnerHost(sandbox, platform) &&
    runnerHarness.safeParse(sandbox.harnessId).success &&
    sandbox.defersWorkspace &&
    !sandbox.agent &&
    !sandbox.restoreFrom &&
    !sandbox.restoresWorkspace &&
    !sandbox.replacingDevice &&
    (!sandbox.repoUrl || githubRepo(sandbox.repoUrl))
  return eligible ? "candidate" : "server"
}

const runnerSupportsPreferences = async (
  environment: MachineEnvironment,
  sandbox: StoredSandbox
) => {
  const preferences = await environment.entries("harnesses")
  return preferences.every(
    (entry) =>
      entry.key === sandbox.harnessId &&
      entry.timestamp.deviceId === sandbox.createdOn &&
      !entry.deleted &&
      isDeepStrictEqual(entry.value, cloudHarnessDefault)
  )
}

export const selectRunner = async (
  deps: ManagerDeps,
  record: RecordWriter,
  plan: ReturnType<typeof runnerPlan>,
  archiveBase: string | undefined,
  managedServer = false
) => {
  if (plan === "pinned") return true
  if (plan === "server" || !archiveBase) return false
  const current = await deps.records.existing(record.current().id)
  const harness = runnerHarness.safeParse(current.harnessId)
  if (!harness.success || (harness.data !== "codex" && !managedServer)) return false
  if (!(await runnerSupportsPreferences(deps.environment, current))) return false
  const account = await runnerAccount(deps.environment, harness.data)
  if (!account) return false
  await record.update({
    harnessId: harness.data,
    runner: {
      projectId: deps.services.runtime.newId(),
      harnessId: harness.data,
      accountId: account.accountId,
      ...(managedServer && { managedServer: true as const }),
      archiveBase
    }
  })
  return true
}

const workspaceSource = async (deps: ManagerDeps, sandbox: StoredSandbox) => {
  if (!sandbox.workspaceId) return undefined
  return deps.services.store.workspaces.get(
    deps.userId,
    sandbox.workspaceId,
    sandbox.restoreFrom ?? sandbox.id
  )
}

export const setupForRunner = async (
  deps: ManagerDeps,
  id: string,
  deviceId: string
): Promise<ManagedRunnerSetup> => {
  const sandbox = await deps.records.existing(id)
  if (
    !sandbox.runner ||
    sandbox.state !== "bootstrapping" ||
    sandbox.cancelled ||
    !sandbox.provisionId ||
    !runnerHost(sandbox, sandbox.platform) ||
    (await deps.account.redeemedDevices([id], Date.parse(sandbox.createdAt))).get(id) !== deviceId
  )
    throw new SandboxFailure(403, "Only the joining sandbox can request setup")
  const workspace = await workspaceSource(deps, sandbox)
  const harnessId = pinnedRunnerHarness(sandbox)
  if (
    workspace &&
    (workspace.harnessId !== harnessId || workspace.accountId !== sandbox.runner.accountId)
  )
    throw new SandboxFailure(409, "This runner no longer matches the workspace sign-in")
  const account = await runnerAccount(deps.environment, harnessId, sandbox.runner.accountId)
  if (!account)
    throw new SandboxFailure(409, `Reconnect ${runnerNames[harnessId]} to start this sandbox`)
  const chatKey =
    workspace?.chatKey ?? (await deps.services.store.secret(deps.userId, "runner-key", id))
  if (typeof chatKey !== "string")
    throw new SandboxFailure(409, "The sandbox has no saved chat key")
  const { repoUrl } = workspace ?? sandbox
  const gitToken = await runnerGitToken(deps.environment, repoUrl)
  return {
    harnessId,
    accountId: account.accountId,
    credentialId: account.credential.id,
    chatKey,
    projectId: workspace?.remoteProjectId ?? sandbox.runner.projectId,
    projectName: workspace?.projectName ?? (sandbox.projectName || sandbox.name),
    createdAt: workspace?.createdAt ?? sandbox.createdAt,
    ...(repoUrl ? { repoUrl } : {}),
    ...(gitToken ? { gitToken } : {})
  }
}

export const installRunner = async (
  deps: ManagerDeps,
  record: RecordWriter,
  provider: SandboxProvider,
  say: (line: string) => Promise<void>
) => {
  const sandbox = record.current()
  const id = sandbox.providerMachineId
  if (!id || !sandbox.runner) throw new Error("The sandbox runner is unavailable")
  const steps = stepper(deps, record)
  if (!sandbox.steps?.some((step) => step.stage === "install" && step.endedAt)) {
    await steps.begin("install")
    await say("Installing the Codevisor runner")
    const installed = await provider.exec(
      id,
      installRunnerRequest(sandbox.runner.archiveBase, pinnedRunnerHarness(sandbox))
    )
    if (installed.exitCode !== 0) throw new Error("Could not install the Codevisor runner")
    await steps.end("install")
  }
  const workspace = await workspaceSource(deps, sandbox)
  const stored = await deps.services.store.secret(deps.userId, "runner-key", sandbox.id)
  if (!stored) {
    let key: unknown = workspace?.chatKey
    if (!key && sandbox.restoreFrom)
      key = await deps.services.store.secret(deps.userId, "runner-key", sandbox.restoreFrom)
    if ((sandbox.replacingDevice || sandbox.restoreFrom) && typeof key !== "string")
      throw new Error("The previous sandbox's chat key is unavailable")
    await deps.services.store.putSecret(
      deps.userId,
      "runner-key",
      sandbox.id,
      key ?? toBase64Url(crypto.getRandomValues(new Uint8Array(32)))
    )
  }
  await steps.begin("signIn")
  await steps.begin("sync")
  await steps.begin("clone")
  await say("Connecting to Codevisor Cloud and preparing the project")
  const invite = await deps.account.invite(provider.definition.id, sandbox.id)
  const branches: string[] = []
  if (
    sandbox.repoUrl &&
    (sandbox.replacingDevice || (sandbox.restoreFrom && sandbox.cloudRecovery))
  ) {
    const fallback = "codevisor/" + sandbox.runner.projectId
    if (workspace?.branch && workspace.branch !== fallback) branches.push(workspace.branch)
    branches.push(fallback)
  }
  const result = await provider.exec(
    id,
    joinRunnerRequest(invite, sandbox.id, sandbox.name, deps.bootstrap.serverEnvironment, branches)
  )
  if (result.exitCode !== 0)
    throw new Error(`The Codevisor runner exited during setup (exit code ${result.exitCode}).`)
}
