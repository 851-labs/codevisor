import {
  isCloudHostedSandboxProvider,
  SHARED_ACCOUNTS_NAMESPACE,
  type ManagedRunnerSetup
} from "@codevisor/api"
import { toBase64Url } from "@codevisor/cloud-crypto"
import { selectedSharedAccount } from "@codevisor/harness-manager/sign-ins"
import {
  installRunnerRequest,
  joinRunnerRequest,
  type SandboxProvider
} from "@codevisor/sandboxes/core"

import type { MachineEnvironment } from "./environment.js"
import { SandboxFailure } from "./errors.js"
import type { ManagerDeps, RecordWriter } from "./manager-deps.js"
import type { StoredSandbox } from "./records.js"
import { stepper } from "./setup-steps.js"

export const runnerAccount = async (
  environment: MachineEnvironment,
  harnessId: "codex" | "claude-code",
  pinned?: string
) => {
  const entries = await environment.entries(SHARED_ACCOUNTS_NAMESPACE)
  const account = selectedSharedAccount(entries, harnessId, pinned)
  if (!account?.credential || !("key" in account.credential)) return undefined
  return { accountId: account.id, credential: account.credential }
}

const codexAccount = (environment: MachineEnvironment, pinned?: string) =>
  runnerAccount(environment, "codex", pinned)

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
  credentialId: string
) => {
  const account = await codexAccount(environment, accountId)
  if (!account || account.credential.id !== credentialId)
    throw new SandboxFailure(403, "That sign-in isn't assigned to this runner")
  return account.credential
}

export const runnerHost = (sandbox: StoredSandbox, platform: unknown) =>
  platform === "linux" &&
  sandbox.createdOn === "codevisor-cloud" &&
  isCloudHostedSandboxProvider(sandbox.provider)

export const runnerPlan = (sandbox: StoredSandbox, platform: unknown) => {
  if (sandbox.runner) {
    if (!runnerHost(sandbox, platform)) throw new Error("The sandbox runner is unavailable")
    return "pinned"
  }
  const eligible =
    runnerHost(sandbox, platform) &&
    sandbox.harnessId === "codex" &&
    sandbox.defersWorkspace &&
    !sandbox.agent &&
    !sandbox.restoreFrom &&
    !sandbox.restoresWorkspace &&
    !sandbox.replacingDevice &&
    (!sandbox.repoUrl || githubRepo(sandbox.repoUrl))
  return eligible ? "candidate" : "server"
}

export const selectRunner = async (
  deps: ManagerDeps,
  record: RecordWriter,
  plan: ReturnType<typeof runnerPlan>,
  archiveBase: string | undefined
) => {
  if (plan === "pinned") return true
  if (plan === "server" || !archiveBase) return false
  const account = await codexAccount(deps.environment)
  if (!account) return false
  await record.update({
    runner: { projectId: deps.services.runtime.newId(), accountId: account.accountId, archiveBase }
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
  const account = await codexAccount(
    deps.environment,
    workspace?.accountId ?? sandbox.runner.accountId
  )
  if (!account) throw new SandboxFailure(409, "Reconnect Codex to start this sandbox")
  const chatKey =
    workspace?.chatKey ?? (await deps.services.store.secret(deps.userId, "runner-key", id))
  if (typeof chatKey !== "string")
    throw new SandboxFailure(409, "The sandbox has no saved chat key")
  const { repoUrl } = workspace ?? sandbox
  const gitToken = await runnerGitToken(deps.environment, repoUrl)
  return {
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
    await say("Installing the Codevisor runner and Codex")
    const installed = await provider.exec(id, installRunnerRequest(sandbox.runner.archiveBase))
    if (installed.exitCode !== 0)
      throw new Error("Could not install the Codevisor runner and Codex")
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
    throw new Error(
      "The runner couldn't join or prepare the project. Check the repository and Codex sign-in."
    )
}
