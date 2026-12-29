import { mkdir, writeFile } from "node:fs/promises"
import { homedir } from "node:os"
import { join } from "node:path"

import { ManagedRunnerSetup } from "@codevisor/api"
import { redeemMachineInvite } from "@codevisor/cloud-client"
import { fromBase64Url } from "@codevisor/cloud-crypto"
import { checkoutNewBranch, runGit } from "@codevisor/worktrees"
import { Schema } from "effect"

import { cloneManagedRepository } from "./managed-git.js"
import { gitIdentity } from "./managed-work.js"
import {
  discoverEndpoints,
  STANDALONE_CONFIG_FILE,
  type StandaloneConfig
} from "./standalone-config.js"

const enrollment = Schema.decodeUnknownSync(
  Schema.Struct({
    sandboxId: Schema.NonEmptyString,
    inviteCode: Schema.NonEmptyString,
    name: Schema.NonEmptyString
  })
)

const checkout = async (dataDir: string, setup: ManagedRunnerSetup, folder: string) => {
  if (!setup.repoUrl) {
    await mkdir(folder, { mode: 0o700 })
    await runGit("init", ["init", "-b", "main"], folder)
    await runGit(
      "commit",
      ["commit", "--allow-empty", "-m", "Start sandbox project"],
      folder,
      gitIdentity()
    )
    return
  }
  await cloneManagedRepository(dataDir, folder, setup.repoUrl, setup.gitToken)
  await checkoutNewBranch(folder, "codevisor/" + setup.projectId)
}

export const provisionRunner = async (
  dataDir: string,
  input: string,
  fetchImpl: typeof fetch = fetch,
  home = homedir()
) => {
  const { name, inviteCode, sandboxId } = enrollment(JSON.parse(input))
  const credentials = await redeemMachineInvite(fetchImpl, inviteCode, name)
  const { api } = await discoverEndpoints(credentials.serverUrl, fetchImpl)
  const response = await fetchImpl(
    api + "/api/machine/sandboxes/" + encodeURIComponent(sandboxId) + "/runner-setup",
    {
      method: "POST",
      headers: { "x-api-key": credentials.apiKey },
      redirect: "error",
      signal: AbortSignal.timeout(30_000)
    }
  )
  if (!response.ok) throw new Error("Cloud refused runner setup (" + String(response.status) + ")")
  const setup: unknown = await response.json().catch(() => undefined)
  if (!Schema.is(ManagedRunnerSetup)(setup)) throw new Error("Invalid runner setup")
  if (fromBase64Url(setup.chatKey).length !== 32) throw new Error("Invalid runner chat key")
  const folderPath = join(home, ".codevisor", "project")
  await mkdir(join(home, ".codevisor"), { recursive: true, mode: 0o700 })
  await checkout(dataDir, setup, folderPath)
  const config: StandaloneConfig = {
    name,
    ...credentials,
    chatKey: setup.chatKey,
    project: {
      sandboxId,
      id: setup.projectId,
      name: setup.projectName,
      createdAt: setup.createdAt,
      folderPath,
      harnessId: setup.harnessId ?? "codex",
      accountId: setup.accountId,
      credentialId: setup.credentialId,
      ...(setup.repoUrl ? { repoUrl: setup.repoUrl } : {})
    }
  }
  await mkdir(dataDir, { recursive: true, mode: 0o700 })
  await writeFile(join(dataDir, STANDALONE_CONFIG_FILE), JSON.stringify(config), {
    mode: 0o600,
    flag: "wx"
  })
}
