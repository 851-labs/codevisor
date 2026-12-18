import { spawn } from "node:child_process"
import { PassThrough, type Readable, type Writable } from "node:stream"

import { gitExecutable } from "@codevisor/worktrees"

export class GitCommandError extends Error {
  override readonly name = "GitCommandError"

  constructor(
    readonly args: ReadonlyArray<string>,
    readonly stderr: string,
    readonly exitCode: number | null
  ) {
    super(gitFailureMessage(stderr, exitCode))
  }
}

const gitFailureMessage = (stderr: string, exitCode: number | null): string => {
  const lines = stderr
    .split("\n")
    .map((line) => line.replace(/^(error|fatal):\s*/, "").trim())
    .filter((line) => line !== "")
  return lines.length > 0 ? lines.join("\n") : `git exited with ${exitCode}`
}

export interface GitOptions {
  readonly env?: NodeJS.ProcessEnv
  readonly cwd?: string
}

type GitInput = Buffer | string | Readable

export const git = async (args: ReadonlyArray<string>, options: GitOptions = {}): Promise<string> =>
  (await runGit(args, undefined, options)).toString("utf8")

export const gitWithInput = async (
  args: ReadonlyArray<string>,
  input: GitInput,
  options: GitOptions = {}
): Promise<Buffer> => runGit(args, input, options)

export const gitOutput = (
  args: ReadonlyArray<string>,
  input: GitInput,
  options: GitOptions = {}
): Readable => {
  const child = startGit(args, options)
  const output = new PassThrough()
  const stderr = collected(child.stderr)
  child.stdout.pipe(output, { end: false })
  feed(child.stdin, input)
  child.once("error", (cause) => output.destroy(cause))
  child.once("close", (code) => {
    if (code === 0) output.end()
    else output.destroy(new GitCommandError(args, stderr(), code))
  })
  output.once("close", () => {
    if (child.exitCode === null && child.signalCode === null) child.kill()
  })
  return output
}

const runGit = (
  args: ReadonlyArray<string>,
  input: GitInput | undefined,
  options: GitOptions
): Promise<Buffer> =>
  new Promise((resolve, reject) => {
    const child = startGit(args, options)
    const stdout = collected(child.stdout)
    const stderr = collected(child.stderr)
    child.once("error", reject)
    child.once("close", (code) => {
      if (code === 0) resolve(stdout.bytes())
      else reject(new GitCommandError(args, stderr(), code))
    })
    feed(child.stdin, input)
  })

const startGit = (args: ReadonlyArray<string>, options: GitOptions) =>
  spawn(gitExecutable(options.env), [...args], {
    env: { ...process.env, ...options.env, GIT_TERMINAL_PROMPT: "0" },
    ...(options.cwd === undefined ? {} : { cwd: options.cwd }),
    windowsHide: true,
    stdio: ["pipe", "pipe", "pipe"]
  })

const feed = (stdin: Writable, input: GitInput | undefined): void => {
  stdin.on("error", () => undefined)
  if (input === undefined || typeof input === "string" || Buffer.isBuffer(input)) {
    stdin.end(input)
    return
  }
  input.once("error", () => stdin.end())
  input.pipe(stdin)
}

interface Collected {
  (): string
  readonly bytes: () => Buffer
}

const collected = (stream: Readable): Collected => {
  const chunks: Buffer[] = []
  stream.on("data", (chunk: Buffer) => chunks.push(chunk))
  const bytes = (): Buffer => Buffer.concat(chunks)
  return Object.assign(() => bytes().toString("utf8"), { bytes })
}
