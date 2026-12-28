import { lstat } from "node:fs/promises"
import { join } from "node:path"

import { cloneRepository, runGit } from "@codevisor/worktrees"

import type { UploadClientOptions } from "./chat-upload-client.js"
import { openGitHelper, type GitHelper } from "./git-credential-helper.js"
import type { ManagedProject } from "./standalone-config.js"

type GitCloud = Pick<UploadClientOptions, "api" | "apiKey" | "fetch">

const requestTimeoutMs = 30_000

export const cloneManagedRepository = async (
  dataDir: string,
  folder: string,
  repoUrl: string,
  gitToken?: string
) => {
  const helper = await openGitHelper(dataDir, repoUrl, async () => gitToken)
  try {
    await cloneRepository(repoUrl, folder, undefined, cloneEnvironment(helper.config))
    const local = await repositoryConfig(folder)
    await includeCredentials(folder, local, helper.config)
  } finally {
    await helper.close()
  }
}

export const startManagedGit = async (
  dataDir: string,
  project: ManagedProject,
  cloud: GitCloud,
  log: (line: string) => void = console.warn
) => {
  const { folderPath, repoUrl } = project
  if (!repoUrl) return undefined

  let helper: GitHelper | undefined
  try {
    const local = await repositoryConfig(folderPath)
    helper = await openGitHelper(dataDir, repoUrl, (signal) => requestToken(project, cloud, signal))
    await includeCredentials(folderPath, local, helper.config)
    return helper
  } catch {
    await helper?.close()
    log("Could not configure GitHub authentication for this project")
    return undefined
  }
}

const requestToken = async (project: ManagedProject, cloud: GitCloud, signal: AbortSignal) => {
  const path = "/api/machine/sandboxes/" + encodeURIComponent(project.sandboxId) + "/git-credential"
  const response = await (cloud.fetch ?? fetch)(cloud.api() + path, {
    method: "POST",
    headers: { "x-api-key": cloud.apiKey, "content-type": "application/json" },
    body: JSON.stringify({ projectId: project.id, repoUrl: project.repoUrl }),
    redirect: "error",
    signal: AbortSignal.any([signal, AbortSignal.timeout(requestTimeoutMs)])
  })
  if (response.status !== 200) {
    await response.body?.cancel()
    return undefined
  }
  const body: unknown = await response.json()
  const token = Reflect.get(Object(body), "gitToken")
  if (typeof token === "string") return token
  return undefined
}

const cloneEnvironment = (config: string): NodeJS.ProcessEnv => ({
  PATH: process.env.PATH,
  HOME: process.env.HOME,
  GIT_CONFIG_GLOBAL: config,
  GIT_CONFIG_NOSYSTEM: "1",
  GIT_ALLOW_PROTOCOL: "https"
})

const repositoryConfig = async (folder: string) => {
  const gitDir = join(folder, ".git")
  const uid = process.getuid?.()
  for (const path of [folder, gitDir]) {
    const directory = await lstat(path)
    if (!directory.isDirectory() || directory.uid !== uid)
      throw new Error("The checkout must belong to the runner")
  }

  const local = join(gitDir, "config")
  const file = await lstat(local)
  if (!file.isFile() || file.uid !== uid)
    throw new Error("Git configuration must belong to the runner")
  return local
}

const includeCredentials = async (folder: string, local: string, config: string) => {
  await runGit(
    "runner-credentials",
    ["config", "--file", local, "--fixed-value", "--replace-all", "include.path", config, config],
    folder
  )
}
