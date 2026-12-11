import {
  archivedSkillEntry,
  cloudExecuteSkill,
  DESCRIBE_SKILL_PATH,
  DESCRIBE_SKILLS_PATH,
  SkillListing,
  SkillReading,
  skillsToolDescription,
  skillsToolResult,
  type SkillEntry,
  type SkillsToolResult,
  type SkillSummary
} from "@codevisor/mcp/gateway-core"

import type { CloudAccess, GrantRuntime } from "./grants.js"
import { accountMachine, grantOrigin } from "./hosted-calls.js"

export interface SkillCatalog {
  readonly skills: ReadonlyArray<SkillSummary>
  readonly note?: string
  readonly read: (name: string, file: string | undefined) => Promise<SkillsToolResult>
}

export type SkillCatalogSource = (runtime: GrantRuntime) => Promise<SkillCatalog | undefined>

export const NO_MACHINE_NOTE =
  "None of your machines is online, so these are only Codevisor's built-in guides. Your own skills and your plugins' skills appear here when one of your machines is online."

const EXECUTE = cloudExecuteSkill.name

export const SKILL_LISTING_TIMEOUT_MS = 5_000

const cloudExecute = async (): Promise<SkillsToolResult> => ({
  isError: false,
  text: await cloudExecuteSkill.load({ enabledIds: new Set() })
})

export const machineSkills: SkillCatalogSource = async (runtime) => {
  const peer = accountMachine(runtime)
  if (peer === undefined) return undefined
  const call = async (path: string, args: unknown): Promise<unknown> =>
    runtime.fleet.invoke(peer, path, args, grantOrigin(runtime))
  const listed = SkillListing.safeParse(
    await Promise.race([
      call(DESCRIBE_SKILLS_PATH, {}).catch(() => undefined),
      new Promise((resolve) => setTimeout(resolve, SKILL_LISTING_TIMEOUT_MS, undefined))
    ])
  )
  if (!listed.success) return undefined
  return {
    skills: listed.data.skills.map((skill) =>
      skill.name === EXECUTE ? { ...skill, summary: cloudExecuteSkill.summary } : skill
    ),
    read: async (name, file) => {
      if (name === EXECUTE && file === undefined) return cloudExecute()
      const answered = await call(DESCRIBE_SKILL_PATH, {
        name,
        ...(file === undefined ? {} : { file })
      }).catch((cause: unknown) => cause)
      if (answered instanceof Error) {
        return {
          isError: true,
          text: `Couldn't read ${name} from ${peer.name}: ${answered.message}`
        }
      }
      const read = SkillReading.safeParse(answered)
      if (read.success) return read.data
      return { isError: true, text: `${peer.name} answered ${name} with something unreadable` }
    }
  }
}

export const CLOUD_COPY_NOTE =
  "None of your machines is online, so these are Codevisor's built-in guides and your own skills as your machines last uploaded them to Codevisor Cloud. Your plugins' skills appear here when one of your machines is online."

const ARCHIVE_CACHE_LIMIT = 500

export const cloudSkills = (builtins: ReadonlyArray<SkillEntry>): SkillCatalogSource => {
  const archives = new Map<string, Promise<SkillEntry | undefined>>()
  const archived = (cloud: CloudAccess, name: string, hash: string) => {
    const key = `${name}\n${hash}`
    const cached = archives.get(key)
    if (cached !== undefined) return cached
    if (archives.size >= ARCHIVE_CACHE_LIMIT) archives.clear()
    const entry = cloudGet(cloud, `/api/sandbox-skills/${hash}`)
      .then(async (response) => {
        if (response === undefined) return undefined
        return archivedSkillEntry(name, new Uint8Array(await response.arrayBuffer()))
      })
      .catch(() => undefined)
    void entry.then((found) => {
      if (found === undefined) archives.delete(key)
    })
    archives.set(key, entry)
    return entry
  }
  return async (runtime) => {
    const cloud = runtime.cloud()
    const response = await cloudGet(cloud, "/api/sandbox-skills")
    if (response === undefined) return undefined
    const listed = accountSkills(await response.json().catch(() => undefined))
    if (listed === undefined) return undefined
    const builtinNames = new Set(builtins.map((entry) => entry.name))
    const own = await Promise.all(
      listed
        .filter((skill) => !builtinNames.has(skill.name))
        .map((skill) => archived(cloud, skill.name, skill.hash))
    )
    const entries = [...builtins, ...own.filter((entry) => entry !== undefined)]
    return {
      skills: entries.map((entry) => ({
        name: entry.name,
        summary: entry.summary,
        builtin: entry.builtin
      })),
      note: CLOUD_COPY_NOTE,
      read: (name, file) => skillsToolResult(entries, name, file)
    }
  }
}

const cloudGet = async (cloud: CloudAccess, path: string): Promise<Response | undefined> => {
  const response = await fetch(`${cloud.url}${path}`, {
    headers: { authorization: `Bearer ${cloud.token}` },
    signal: AbortSignal.timeout(SKILL_LISTING_TIMEOUT_MS)
  })
  return response.ok ? response : undefined
}

const accountSkills = (
  body: unknown
): ReadonlyArray<{ readonly name: string; readonly hash: string }> | undefined => {
  if (!isRecord(body) || !Array.isArray(body["skills"])) return undefined
  return body["skills"].flatMap((skill: unknown) =>
    isRecord(skill) && typeof skill["name"] === "string" && typeof skill["hash"] === "string"
      ? [{ name: skill["name"], hash: skill["hash"] }]
      : []
  )
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value)

export const bundledSkills =
  (entries: ReadonlyArray<SkillEntry>): SkillCatalogSource =>
  async () => ({
    skills: entries.map((entry) => ({
      name: entry.name,
      summary: entry.summary,
      builtin: entry.builtin
    })),
    note: NO_MACHINE_NOTE,
    read: (name, file) => skillsToolResult(entries, name, file)
  })

export const firstCatalog = async (
  sources: ReadonlyArray<SkillCatalogSource>,
  runtime: GrantRuntime
): Promise<SkillCatalog> => {
  for (const source of sources) {
    const catalog = await source(runtime).catch(() => undefined)
    if (catalog !== undefined) return catalog
  }
  return { skills: [], note: NO_MACHINE_NOTE, read: async () => noSkills }
}

const noSkills: SkillsToolResult = { isError: true, text: "No skills are available right now." }

const asEntries = (skills: ReadonlyArray<SkillSummary>): ReadonlyArray<SkillEntry> =>
  skills.map((skill) => ({
    name: skill.name,
    summary: skill.summary,
    builtin: skill.builtin,
    ...(skill.composer === undefined ? {} : { composer: skill.composer }),
    read: async () => undefined
  }))

export const catalogDescription = (catalog: SkillCatalog): string => {
  const description = skillsToolDescription(asEntries(catalog.skills))
  return catalog.note === undefined ? description : `${description}\n\n${catalog.note}`
}

export const catalogAnswer = async (
  catalog: SkillCatalog,
  name: string | undefined,
  file: string | undefined
): Promise<SkillsToolResult> => {
  const wanted = name?.trim() ?? ""
  if (wanted === "") {
    const index = await skillsToolResult(asEntries(catalog.skills), undefined)
    return catalog.note === undefined
      ? index
      : { ...index, text: `${index.text}\n\n${catalog.note}` }
  }
  const path = file?.trim()
  return catalog.read(wanted, path === undefined || path === "" ? undefined : path)
}
