import { spawn } from "node:child_process"
import { createInterface } from "node:readline"
import { fileURLToPath } from "node:url"

import { withPriority } from "./low-priority.js"
import { copyJobArguments, type CopyJob } from "./tree-copy-job.js"

export interface CopyJobOptions {
  readonly signal?: AbortSignal | undefined
  readonly onBytes?: ((bytes: number) => void) | undefined
}

export type RunCopyJob = (job: CopyJob, options?: CopyJobOptions) => Promise<number>

const jobEntry = fileURLToPath(new URL("./tree-copy-main.js", import.meta.url))
const fileThreads = "16"

export const runCopyJob: RunCopyJob = async (job, options = {}) => {
  options.signal?.throwIfAborted()
  const command = withPriority(process.execPath, [jobEntry, ...copyJobArguments(job)], "utility")
  const child = spawn(command.command, [...command.args], {
    env: { ...process.env, UV_THREADPOOL_SIZE: fileThreads },
    stdio: ["pipe", "pipe", "pipe"],
    windowsHide: true
  })
  const stop = (): void => {
    child.stdin.end()
  }
  options.signal?.addEventListener("abort", stop, { once: true })

  let bytes = 0
  let failure = ""
  createInterface({ input: child.stdout }).on("line", (line) => {
    bytes = Number(line)
    options.onBytes?.(bytes)
  })
  child.stderr.on("data", (chunk: Buffer) => {
    failure += chunk.toString("utf8")
  })

  const code = await new Promise<number | null>((resolve, reject) => {
    child.once("error", reject)
    child.once("close", resolve)
  }).finally(() => options.signal?.removeEventListener("abort", stop))
  options.signal?.throwIfAborted()
  if (code !== 0) throw new Error(failure === "" ? "Copying files stopped early" : failure)
  return bytes
}
