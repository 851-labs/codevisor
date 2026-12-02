import type { Target, Versions } from "./model.js"
import { run } from "./processes.js"

export const wranglerVersions = (
  realtimeDirectory: string,
  token: string,
  target: Target
): Versions => {
  const wrangler = (args: ReadonlyArray<string>) =>
    run("bunx", ["wrangler", ...args], {
      cwd: realtimeDirectory,
      env: {
        CLOUDFLARE_API_TOKEN: token,
        WRANGLER_BUILD_CONDITIONS: "@codevisor/source,workerd,worker,browser"
      }
    })
  return {
    active: async () =>
      versionIds(await wrangler(["deployments", "status", "--name", target.script, "--json"])),
    latestTagged: async (tag) => {
      const versions = JSON.parse(
        await wrangler(["versions", "list", "--name", target.script, "--json"])
      ) as unknown
      return taggedVersions(versions, tag).at(-1)
    },
    message: async (id) =>
      versionMessage(
        JSON.parse(await wrangler(["versions", "view", id, "--name", target.script, "--json"]))
      ),
    upload: async (vars, message) => {
      const output = await wrangler([
        "versions",
        "upload",
        "--name",
        target.script,
        "--tag",
        target.versionTag,
        "--message",
        message,
        ...Object.entries(vars).flatMap(([name, value]) => ["--var", `${name}:${value}`])
      ])
      const id = /Version ID:\s*(\S+)/i.exec(output)?.[1]
      if (id === undefined) throw new Error("wrangler versions upload didn't report a version id")
      return id
    },
    deploy: async (id, message) => {
      await wrangler([
        "versions",
        "deploy",
        `${id}@100%`,
        "--name",
        target.script,
        "--message",
        message,
        "--yes"
      ])
    }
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

export const taggedVersions = (versions: unknown, tag: string): string[] =>
  (Array.isArray(versions) ? versions : [])
    .filter((version) => annotation(version, "workers/tag") === tag)
    .toSorted((first, second) => String(created(first)).localeCompare(String(created(second))))
    .map((version) => String(Reflect.get(Object(version), "id")))

export const versionMessage = (version: unknown): string => {
  const message = annotation(version, "workers/message")
  return typeof message === "string" ? message : ""
}

const annotation = (version: unknown, name: string): unknown =>
  Reflect.get(Object(Reflect.get(Object(version), "annotations")), name)

const created = (version: unknown): unknown =>
  Reflect.get(Object(Reflect.get(Object(version), "metadata")), "created_on")
