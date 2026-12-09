import {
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

import type { GrantRuntime } from "./grants.js"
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
