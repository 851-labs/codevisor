import {
  makeDirectoryShellEnvCache,
  makeShellEnvCache,
  resolveShellEnv
} from "@codevisor/agent-runtime"
import { makeGitHosts } from "@codevisor/git-hosts"
import { makeLocalCheckouts, useGitEnvironment } from "@codevisor/worktrees"

const shell = makeShellEnvCache(() => resolveShellEnv())
const folders = makeDirectoryShellEnvCache((cwd) => resolveShellEnv({ cwd }), {
  fallback: shell.current
})
const checkouts = makeLocalCheckouts({
  gitEnvironment: (directory) =>
    directory === undefined ? shell.current() : folders.current(directory),
  findPullRequest: makeGitHosts().github.findPullRequest
})
useGitEnvironment(shell.current)

export const nodeCheckouts = () => checkouts
