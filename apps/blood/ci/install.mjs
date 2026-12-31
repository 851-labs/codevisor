import { appendFileSync, mkdirSync, mkdtempSync, rmSync } from "node:fs"
import { isAbsolute, join } from "node:path"

import {
  bloodRelease as pinnedRelease,
  clientUse,
  unpackBlood
} from "../../../packages/devtools/src/blood-release.ts"

export function bloodRelease(platform = process.platform, arch = process.arch) {
  return pinnedRelease(clientUse(platform), platform, arch)
}

export async function installBlood({
  release = bloodRelease(),
  env = process.env,
  fetch = globalThis.fetch
} = {}) {
  const runner = runnerPath(env, "RUNNER_TEMP")
  const githubEnv = runnerPath(env, "GITHUB_ENV")
  const directory = mkdtempSync(join(runner, "blood-"))
  try {
    const binary = await unpackBlood(release, directory, fetch)
    const cache = join(directory, "cache")
    mkdirSync(cache, { mode: 0o700 })
    appendFileSync(githubEnv, `BLOOD_BIN=${binary}\nBLOOD_CACHE_DIR=${cache}\n`)
    return { BLOOD_BIN: binary, BLOOD_CACHE_DIR: cache }
  } catch (error) {
    rmSync(directory, { recursive: true, force: true })
    throw error
  }
}

function runnerPath(env, name) {
  const path = env[name]
  const valid = path && isAbsolute(path) && !/[\r\n]/.test(path)
  if (!valid) throw new Error(`Expected an absolute single-line path in ${name}`)
  return path
}

if (import.meta.main ?? process.argv[1] === import.meta.filename) await installBlood()
