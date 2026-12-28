import { fileURLToPath } from "node:url"

import { HttpFailure, writeJson, type MachineSessionRoutes } from "@codevisor/machine-routes"
import {
  AUTOMATION_SKILLS,
  composerSkills,
  executeSkill,
  packagedSkill,
  skillEntries,
  type SkillEntry
} from "@codevisor/mcp/gateway-core"

import type { RunnerSkills } from "./runner-skills.js"

export const runnerGuides = () =>
  skillEntries(
    [
      executeSkill,
      ...AUTOMATION_SKILLS.filter((skill) => skill.gate === "codevisor").map((skill) =>
        packagedSkill({
          ...skill,
          path: () =>
            fileURLToPath(
              new URL(
                "../../../automation/resources/automation-skills/" + skill.name + "/SKILL.md",
                import.meta.url
              )
            )
        })
      )
    ],
    { enabledIds: new Set(["codevisor"]) },
    undefined
  )

export const runnerSkillRoutes = (saved: RunnerSkills): MachineSessionRoutes["request"] => {
  const guides = runnerGuides()
  return async (req, res, url) => {
    if (req.method !== "GET") return false
    if (url.pathname === "/v1/composer-skills") {
      const entries = [...(await guides), ...(await saved())]
      writeJson(res, 200, { skills: composerSkills(entries) })
      return true
    }
    if (url.pathname === "/v1/skills") {
      writeJson(res, 200, { dir: "", skills: (await saved()).map(summary) })
      return true
    }
    const match = /^\/v1\/skills\/([^/]+)$/.exec(url.pathname)
    if (!match) return false
    const name = decodeURIComponent(match[1]!)
    const entry = (await saved()).find((item) => item.name === name)
    const content = (await entry?.readFile?.("SKILL.md")) ?? (await entry?.read())
    if (content === undefined) throw new HttpFailure(404, "Unknown skill")
    writeJson(res, 200, { content })
    return true
  }
}
const summary = (entry: SkillEntry) => ({
  name: entry.name,
  directoryName: entry.name,
  description: entry.summary,
  path: ""
})
