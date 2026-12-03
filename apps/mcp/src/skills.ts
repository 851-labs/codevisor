import { join } from "node:path"
import { fileURLToPath } from "node:url"

import {
  AUTOMATION_SKILLS,
  CLOUD_SKILL_NAMES,
  cloudExecuteSkill,
  packagedSkill,
  skillEntries,
  type BuiltinSkill,
  type SkillEntry
} from "@codevisor/mcp/gateway-core"

const cloudSkillNames: ReadonlySet<string> = new Set(CLOUD_SKILL_NAMES)

const skillPath = (name: string, skillsDir: string | undefined): string =>
  skillsDir === undefined
    ? fileURLToPath(import.meta.resolve(`@codevisor/automation/automation-skills/${name}/SKILL.md`))
    : join(skillsDir, name, "SKILL.md")

export const hostedSkills = (skillsDir?: string): ReadonlyArray<BuiltinSkill> => [
  cloudExecuteSkill,
  ...AUTOMATION_SKILLS.filter((skill) => cloudSkillNames.has(skill.name)).map((skill) =>
    packagedSkill({
      name: skill.name,
      summary: skill.summary,
      path: () => skillPath(skill.name, skillsDir)
    })
  )
]

export const hostedSkillEntries = (skillsDir?: string): Promise<ReadonlyArray<SkillEntry>> =>
  skillEntries(hostedSkills(skillsDir), { enabledIds: new Set() }, undefined)
