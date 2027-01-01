import { execFile } from "node:child_process"
import { promisify } from "node:util"

import { harnessInvocation, binaryIdentity } from "@codevisor/agent-runtime"

export interface OpenCodeVersionProbeDeps {
  readonly run?: (command: string) => Promise<string>
  readonly identity?: (command: string) => string | undefined
}

export const ASSUMED_VERSION = "2.0.0"

export const wasTooSlow = (cause: unknown): boolean =>
  cause instanceof Error &&
  (("killed" in cause && cause.killed === true) || ("code" in cause && cause.code === "ETIMEDOUT"))

const runVersion = async (command: string) =>
  (
    await promisify(execFile)(...harnessInvocation(command, ["--version"]), {
      windowsHide: true,
      timeout: 5_000
    })
  ).stdout

export const parseOpenCodeMajorVersion = (output: string): number | undefined => {
  const match = output.match(/\bv?(\d+)\.\d+\.\d+/)
  return match?.[1] === undefined ? undefined : Number(match[1])
}

export const makeOpenCodeVersionProbe = (deps: OpenCodeVersionProbeDeps = {}) => {
  const run = deps.run ?? runVersion
  const identity = deps.identity ?? binaryIdentity
  const cache = new Map<
    string,
    { readonly identity: string | undefined; readonly major: Promise<number | undefined> }
  >()
  return async (command: string): Promise<number | undefined> => {
    const current = identity(command)
    const cached = cache.get(command)
    if (cached !== undefined && current !== undefined && cached.identity === current) {
      return cached.major
    }
    const forget = () => {
      if (cache.get(command)?.major === major) cache.delete(command)
    }
    const major = run(command)
      .catch((cause: unknown) => (wasTooSlow(cause) ? run(command) : Promise.reject(cause)))
      .catch((cause: unknown) => {
        forget()
        return wasTooSlow(cause) ? ASSUMED_VERSION : ""
      })
      .then(parseOpenCodeMajorVersion)
    cache.set(command, { identity: current, major })
    return major
  }
}
