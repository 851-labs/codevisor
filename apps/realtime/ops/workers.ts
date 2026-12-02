import { mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"

import type { DeployInput, Target, Workers } from "./model.js"
import { run } from "./processes.js"

export const wranglerWorkers = (directory: string, token: string, target: Target): Workers => {
  const wrangler = (args: ReadonlyArray<string>) =>
    run("bunx", ["wrangler", ...args], {
      cwd: directory,
      env: {
        CLOUDFLARE_API_TOKEN: token,
        WRANGLER_BUILD_CONDITIONS: "@codevisor/source,workerd,worker,browser"
      }
    })
  return {
    active: async () =>
      versionIds(await wrangler(["deployments", "status", "--name", target.script, "--json"])),
    deploy: async (input) => {
      const output = await withDeployFiles(directory, target, input, (config, secrets) =>
        wrangler(["deploy", "--config", config, "--secrets-file", secrets])
      )
      const version = /Current Version ID:\s*([0-9a-f-]{36})/i.exec(output)?.[1]
      if (version === undefined) throw new Error("wrangler deploy didn't report a version id")
      return version
    },
    activate: async (version, message) => {
      await wrangler([
        "versions",
        "deploy",
        `${version}@100%`,
        "--name",
        target.script,
        "--message",
        message,
        "--yes"
      ])
    }
  }
}

const withDeployFiles = async <T>(
  directory: string,
  target: Target,
  input: DeployInput,
  deploy: (config: string, secrets: string) => Promise<T>
): Promise<T> => {
  const secretsDirectory = await mkdtemp(join(tmpdir(), "realtime-secrets-"))
  const config = join(directory, `wrangler.deploy.${target.script}.json`)
  const secrets = join(secretsDirectory, "secrets.json")
  try {
    await writeFile(config, JSON.stringify(input.config, null, 2))
    await writeFile(secrets, JSON.stringify(input.secrets), { mode: 0o600 })
    return await deploy(config, secrets)
  } finally {
    await rm(config, { force: true })
    await rm(secretsDirectory, { recursive: true, force: true })
  }
}

export const versionIds = (statusJson: string): string[] => {
  const status: unknown = JSON.parse(statusJson)
  const listed: unknown = Reflect.get(Object(status), "versions")
  const versions: unknown[] = Array.isArray(listed) ? listed : []
  return versions
    .map(
      (version) => Reflect.get(Object(version), "version_id") ?? Reflect.get(Object(version), "id")
    )
    .filter((id): id is string => typeof id === "string")
}
