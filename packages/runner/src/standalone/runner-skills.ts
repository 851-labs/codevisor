import { AccountSkillsResponse, type AccountSkill } from "@codevisor/api"
import {
  archivedSkillEntry,
  AUTOMATION_SKILLS,
  executeSkill,
  type SkillEntry
} from "@codevisor/mcp/gateway-core"
import { Effect, Schema } from "effect"

import type { UploadClientOptions } from "./chat-upload-client.js"

export type RunnerSkills = () => Promise<SkillEntry[]>

type SkillCloud = Pick<UploadClientOptions, "api" | "apiKey" | "fetch" | "timeoutMs">
type GetSkill = (hash?: string) => Promise<Response | undefined>

interface CachedSkill {
  readonly hash: string
  readonly entry: SkillEntry
}

export const makeRunnerSkills = (cloud: SkillCloud, sandboxId: string): RunnerSkills => {
  let cache = new Map<string, CachedSkill>()
  return async () => {
    const get = skillRequest(cloud, sandboxId)
    const catalog = await savedSkills(get).catch(() => [])
    const loaded = await loadArchives(catalog, get, cache)
    cache = new Map(loaded.map((skill) => [skill.entry.name, skill]))
    return loaded.map((skill) => skill.entry)
  }
}

const timeoutMs = 5_000
const archiveConcurrency = 6
const decodeCatalog = Schema.decodeUnknownSync(AccountSkillsResponse)
const reservedNames = new Set([
  executeSkill.name,
  ...AUTOMATION_SKILLS.map((skill) => skill.name),
  "attaching-files",
  "create-codevisor-plugin"
])

const skillRequest = (cloud: SkillCloud, sandboxId: string): GetSkill => {
  const url = cloud.api() + "/api/machine/sandboxes/" + encodeURIComponent(sandboxId) + "/skills"
  const signal = AbortSignal.timeout(cloud.timeoutMs ?? timeoutMs)
  return async (hash) => {
    const response = await (cloud.fetch ?? fetch)(hash === undefined ? url : url + "/" + hash, {
      headers: { "x-api-key": cloud.apiKey },
      redirect: "error",
      signal
    })
    if (response.ok) return response
    await response.body?.cancel()
    return undefined
  }
}

const savedSkills = async (get: GetSkill) => {
  const response = await get()
  if (!response) return []

  const { skills } = decodeCatalog(await response.json())
  const unique = new Map<string, AccountSkill>()
  for (const skill of skills) {
    if (!validSkill(skill)) continue
    if (!unique.has(skill.name)) unique.set(skill.name, skill)
  }
  return [...unique.values()]
}

const validSkill = ({ name, hash }: AccountSkill) =>
  /^[a-f0-9]{64}$/.test(hash) &&
  name.length > 0 &&
  name === name.trim() &&
  !name.startsWith(".") &&
  !/[\\/:\p{Cc}\p{Zl}\p{Zp}]/u.test(name) &&
  !reservedNames.has(name.toLowerCase())

const loadArchives = async (
  skills: ReadonlyArray<AccountSkill>,
  get: GetSkill,
  cache: ReadonlyMap<string, CachedSkill>
) => {
  const loaded = await Effect.runPromise(
    Effect.forEach(
      skills,
      (skill) => Effect.promise(() => loadArchive(skill, get, cache.get(skill.name))),
      { concurrency: archiveConcurrency }
    )
  )
  return loaded.filter((skill) => skill !== undefined)
}

const loadArchive = async (
  { name, hash }: AccountSkill,
  get: GetSkill,
  cached: CachedSkill | undefined
): Promise<CachedSkill | undefined> => {
  if (cached?.hash === hash) return cached

  try {
    const response = await get(hash)
    if (!response) return undefined

    const entry = archivedSkillEntry(name, new Uint8Array(await response.arrayBuffer()))
    if (!entry) return undefined
    return { hash, entry }
  } catch {
    return undefined
  }
}
