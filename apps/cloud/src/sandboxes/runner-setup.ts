import { isRecord, type ManagedRunnerSetup } from "@codevisor/api"
import { toBase64Url } from "@codevisor/cloud-crypto"
import { credentialPointer } from "@codevisor/harness-manager/sign-ins"
import {
  installRunnerRequest,
  joinRunnerRequest,
  type SandboxProvider
} from "@codevisor/sandboxes/core"

import type { MachineEnvironment } from "./environment.js"
import { SandboxFailure } from "./errors.js"
import type { ManagerDeps, RecordWriter } from "./manager-deps.js"
import { stepper } from "./setup-steps.js"

const codexAccount = async (environment: MachineEnvironment, pinned?: string) => {
  const entries = (await environment.entries("harness-shared-accounts")).filter(
    (entry) => !entry.deleted
  )
  const accounts = entries.flatMap(({ key, value }) => {
    if (
      !isRecord(value) ||
      value.harnessId !== "codex" ||
      value.id !== key ||
      !/^shared-[a-zA-Z0-9-]+$/.test(key)
    )
      return []
    const credential = credentialPointer(value.credential)
    if (!credential || !("key" in credential)) return []
    return [{ accountId: key, credentialId: credential.id }]
  })
  const selection = entries.find((entry) => entry.key === "selected:codex")?.value
  if (!pinned && accounts.length === 1) return accounts[0]
  const selected = isRecord(selection) && selection.automatic !== true ? selection.id : undefined
  return accounts.find((account) => account.accountId === (pinned ?? selected))
}

const githubRepo = /^https:\/\/github\.com\/[a-z0-9_.-]+\/[a-z0-9_.-]+\/?$/i

export const runnerCredential = async (
  environment: MachineEnvironment,
  accountId: string,
  credentialId: string
) => {
  const account = await codexAccount(environment, accountId)
  if (!account || account.credentialId !== credentialId)
    throw new SandboxFailure(403, "That sign-in isn't assigned to this runner")
  return account
}

export const selectRunner = async (
  deps: ManagerDeps,
  record: RecordWriter,
  platform: unknown,
  archiveBase: string | undefined
) => {
  const sandbox = record.current()
  if (sandbox.runner) {
    if (platform !== "linux" || sandbox.provider !== "daytona")
      throw new Error("The sandbox runner is unavailable")
    return true
  }
  if (
    !archiveBase ||
    platform !== "linux" ||
    sandbox.provider !== "daytona" ||
    sandbox.harnessId !== "codex" ||
    !sandbox.defersWorkspace ||
    sandbox.agent ||
    sandbox.restoreFrom ||
    sandbox.restoresWorkspace ||
    sandbox.replacingDevice ||
    (sandbox.repoUrl && !githubRepo.test(sandbox.repoUrl))
  )
    return false
  const account = await codexAccount(deps.environment)
  if (!account) return false
  await record.update({
    runner: { projectId: deps.services.runtime.newId(), accountId: account.accountId, archiveBase }
  })
  return true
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
    sandbox.createdOn !== "codevisor-cloud" ||
    sandbox.provider !== "daytona" ||
    sandbox.platform !== "linux" ||
    (await deps.account.redeemedDevices([id], Date.parse(sandbox.createdAt))).get(id) !== deviceId
  )
    throw new SandboxFailure(403, "Only the joining sandbox can request setup")
  const account = await codexAccount(deps.environment, sandbox.runner.accountId)
  if (!account) throw new SandboxFailure(409, "Reconnect Codex to start this sandbox")
  const chatKey = await deps.services.store.secret(deps.userId, "runner-key", id)
  if (typeof chatKey !== "string")
    throw new SandboxFailure(409, "The sandbox has no saved chat key")
  const { repoUrl } = sandbox
  if (repoUrl && !githubRepo.test(repoUrl))
    throw new SandboxFailure(400, "Unsupported runner repository")
  let gitToken: string | undefined
  if (repoUrl)
    gitToken = (await deps.environment.gitSignIns()).find(
      (signIn) => signIn.host.toLowerCase() === "github.com"
    )?.token
  return {
    ...account,
    chatKey,
    projectId: sandbox.runner.projectId,
    projectName: sandbox.projectName || sandbox.name,
    createdAt: sandbox.createdAt,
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
  const stored = await deps.services.store.secret(deps.userId, "runner-key", sandbox.id)
  if (!stored) {
    let key: unknown
    if (sandbox.restoreFrom)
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
  const result = await provider.exec(
    id,
    joinRunnerRequest(invite, sandbox.id, sandbox.name, deps.bootstrap.serverEnvironment)
  )
  if (result.exitCode !== 0)
    throw new Error(
      "The runner couldn't join or prepare the project. Check the repository and Codex sign-in."
    )
}
