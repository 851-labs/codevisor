import { mkdir, writeFile } from "node:fs/promises"
import { homedir } from "node:os"
import { join } from "node:path"

import { ManagedRunnerSetup } from "@codevisor/api"
import { redeemMachineInvite } from "@codevisor/cloud-client"
import { fromBase64Url } from "@codevisor/cloud-crypto"
import { checkoutNewBranch, cloneRepository, runGit } from "@codevisor/worktrees"
import { Schema } from "effect"

import { snapshotEnvironment } from "./managed-work.js"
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

const checkout = async (setup: ManagedRunnerSetup, folder: string) => {
  if (!setup.repoUrl) {
    await mkdir(folder, { mode: 0o700 })
    await runGit("init", ["init", "-b", "main"], folder)
    await runGit(
      "commit",
      ["commit", "--allow-empty", "-m", "Start sandbox project"],
      folder,
      snapshotEnvironment()
    )
    return
  }
  if (!/^https:\/\/github\.com\/[a-z0-9_.-]+\/[a-z0-9_.-]+\/?$/i.test(setup.repoUrl))
    throw new Error("Invalid runner repository")
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    GIT_ALLOW_PROTOCOL: "https",
    GIT_CONFIG_COUNT: "1",
    GIT_CONFIG_KEY_0: "http.followRedirects",
    GIT_CONFIG_VALUE_0: "false"
  }
  if (setup.gitToken) {
    const authorization = Buffer.from("x-access-token:" + setup.gitToken).toString("base64")
    env.GIT_CONFIG_COUNT = "2"
    env.GIT_CONFIG_KEY_1 = "http.https://github.com/.extraHeader"
    env.GIT_CONFIG_VALUE_1 = "Authorization: Basic " + authorization
  }
  await cloneRepository(setup.repoUrl, folder, undefined, env)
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
  const setup = Schema.decodeUnknownSync(ManagedRunnerSetup)(await response.json())
  if (fromBase64Url(setup.chatKey).length !== 32) throw new Error("Invalid runner chat key")
  const folderPath = join(home, ".codevisor", "project")
  await mkdir(join(home, ".codevisor"), { recursive: true, mode: 0o700 })
  await checkout(setup, folderPath)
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
