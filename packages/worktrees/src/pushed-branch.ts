import { gitCurrentBranch, runGit } from "./git.js"

const origin = "refs/remotes/origin/"

export const pushedBranch = async (
  folder: string,
  env?: NodeJS.ProcessEnv
): Promise<string | undefined> => {
  const branch = await gitCurrentBranch(folder, env ?? process.env)
  if (branch === null) return undefined
  const upstream = await runGit(
    "workspace-upstream",
    ["for-each-ref", "--format=%(upstream)", "--count=1", `refs/heads/${branch}`],
    folder,
    env
  )
  const pushed = upstream.startsWith(origin) ? upstream : `${origin}${branch}`
  return (await refExists(folder, pushed, env)) ? pushed.slice(origin.length) : undefined
}

export const checkoutPushedBranch = async (
  folder: string,
  branch: string,
  env?: NodeJS.ProcessEnv
): Promise<boolean> => {
  if (!(await refExists(folder, `${origin}${branch}`, env))) return false
  await runGit(
    "checkout-pushed-branch",
    ["checkout", "-B", branch, "--track", `origin/${branch}`],
    folder,
    env
  )
  return true
}

const refExists = async (
  folder: string,
  ref: string,
  env: NodeJS.ProcessEnv | undefined
): Promise<boolean> => {
  const found = await runGit(
    "workspace-branch",
    ["for-each-ref", "--format=%(refname)", "--count=1", ref],
    folder,
    env
  )
  return found === ref
}
