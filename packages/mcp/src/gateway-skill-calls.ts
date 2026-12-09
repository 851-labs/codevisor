import { z } from "zod"

import { skillsToolResult, type SkillEntry, type SkillsToolResult } from "./mcp-gateway-skills.js"

export const DESCRIBE_SKILLS_PATH = "describe.skills"
export const DESCRIBE_SKILL_PATH = "describe.skill"

export const SkillSummary = z.object({
  name: z.string(),
  summary: z.string(),
  builtin: z.boolean(),
  composer: z.string().optional()
})
export type SkillSummary = z.infer<typeof SkillSummary>

export const SkillListing = z.object({ skills: z.array(SkillSummary) })
export type SkillListing = z.infer<typeof SkillListing>

export const SkillReading = z.object({ text: z.string(), isError: z.boolean() })

export const describeSkills = (entries: ReadonlyArray<SkillEntry>): SkillListing => ({
  skills: entries.map((entry) => ({
    name: entry.name,
    summary: entry.summary,
    builtin: entry.builtin,
    ...(entry.composer === undefined ? {} : { composer: entry.composer })
  }))
})

export const describeSkill = (
  entries: ReadonlyArray<SkillEntry>,
  input: Readonly<Record<string, unknown>>
): Promise<SkillsToolResult> =>
  skillsToolResult(
    entries,
    typeof input["name"] === "string" ? input["name"] : undefined,
    typeof input["file"] === "string" ? input["file"] : undefined
  )
