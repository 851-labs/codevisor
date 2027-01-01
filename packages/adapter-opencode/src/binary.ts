import { execFileSync } from "node:child_process"

import {
  executablePaths,
  harnessInvocation,
  binaryIdentity,
  OPENCODE_INSTALL_PATH
} from "@codevisor/agent-runtime"

import { ASSUMED_VERSION, wasTooSlow } from "./version.js"

export interface OpenCodeBinaryDeps {
  readonly candidates?: (env: NodeJS.ProcessEnv) => ReadonlyArray<string>
  readonly readVersion?: (path: string) => string | undefined
}

/* v8 ignore start */
const defaultCandidates = (env: NodeJS.ProcessEnv): ReadonlyArray<string> => [
  ...executablePaths("opencode", env),
  ...executablePaths(OPENCODE_INSTALL_PATH, env)
]

const versions = new Map<
  string,
  { readonly identity: string | undefined; readonly output?: string }
>()

const defaultReadVersion = (path: string): string | undefined => {
  const identity = binaryIdentity(path)
  const cached = versions.get(path)
  if (cached !== undefined && identity !== undefined && cached.identity === identity) {
    return cached.output
  }
  let output: string | undefined
  try {
    output = execFileSync(...harnessInvocation(path, ["--version"]), {
      windowsHide: true,
      encoding: "utf8",
      timeout: 5_000
    })
  } catch (cause) {
    if (wasTooSlow(cause)) return ASSUMED_VERSION
    output = undefined
  }
  versions.set(path, { identity, ...(output === undefined ? {} : { output }) })
  return output
}
/* v8 ignore stop */

const parts = (output: string | undefined): ReadonlyArray<number> | undefined => {
  const match = output?.match(/\bv?(\d+)\.(\d+)\.(\d+)/)
  return match === null || match === undefined ? undefined : match.slice(1, 4).map(Number)
}

const newer = (left: ReadonlyArray<number>, right: ReadonlyArray<number>): boolean => {
  for (let index = 0; index < 3; index += 1) {
    if (left[index]! !== right[index]!) return left[index]! > right[index]!
  }
  return false
}

export const makeOpenCodeLocator =
  (deps: OpenCodeBinaryDeps = {}) =>
  (env: NodeJS.ProcessEnv): string | undefined => {
    const candidates = [...new Set((deps.candidates ?? defaultCandidates)(env))]
    const readVersion = deps.readVersion ?? defaultReadVersion
    let best: { readonly path: string; readonly version?: ReadonlyArray<number> } | undefined
    for (const path of candidates) {
      const version = parts(readVersion(path))
      if (best === undefined) {
        best = { path, ...(version === undefined ? {} : { version }) }
      } else if (
        version !== undefined &&
        (best.version === undefined || newer(version, best.version))
      ) {
        best = { path, version }
      }
    }
    return best?.path
  }
