import { SANDBOX_GLOBALS } from "@codevisor/automation/code-execution"
import type { Tool } from "@modelcontextprotocol/server"

import type { CatalogServer } from "./mcp-gateway-catalog.js"
import type { SkillEntry } from "./mcp-gateway-skills.js"

interface SearchQuery {
  readonly normalized: string
  readonly terms: ReadonlyArray<string>
}

interface ScoredText {
  readonly group: string
  readonly name: string
  readonly haystack: string
}

const scoreText = (text: ScoredText, query: SearchQuery): number => {
  const group = text.group.toLowerCase()
  const name = text.name.toLowerCase()
  const haystack = text.haystack.toLowerCase()
  let score = query.normalized.length > 0 && haystack.includes(query.normalized) ? 40 : 0
  for (const term of query.terms) {
    if (group.includes(term)) score += 20
    if (name.includes(term)) score += 12
    if (haystack.includes(term)) score += 4
  }
  return score
}

const toolPath = (server: CatalogServer, tool: Tool): string =>
  server.id === "codevisor" ? tool.name : `${server.id}.${tool.name}`

const toolSearchItem = (server: CatalogServer, tool: Tool, query: SearchQuery) => ({
  kind: "tool" as const,
  path: toolPath(server, tool),
  server: server.id,
  serverName: server.name,
  name: tool.name,
  title: tool.title,
  description: tool.description,
  score: scoreText(
    {
      group: server.name,
      name: tool.name,
      haystack: `${server.name} ${tool.name} ${tool.title ?? ""} ${tool.description ?? ""}`
    },
    query
  )
})

const skillSearchItem = (skill: SkillEntry, query: SearchQuery) => ({
  kind: "skill" as const,
  name: skill.name,
  description: skill.summary,
  next: `Read it: call the skills tool with name "${skill.name}".`,
  score: scoreText(
    { group: "skill", name: skill.name, haystack: `skill ${skill.name} ${skill.summary}` },
    query
  )
})

const globalSearchItem = (global: (typeof SANDBOX_GLOBALS)[number], query: SearchQuery) => ({
  kind: "global" as const,
  name: global.name,
  signature: global.signature,
  description: global.description,
  score: scoreText(
    {
      group: "global",
      name: global.name,
      haystack: `${global.name} ${global.signature} ${global.description}`
    },
    query
  )
})

const searchQuery = (query: string): SearchQuery => {
  const normalized = query.trim().toLowerCase()
  return { normalized, terms: normalized.split(/[^a-z0-9]+/).filter((term) => term.length > 1) }
}

const searchKey = (item: {
  readonly kind: string
  readonly name: string
  readonly path?: string
}): string => `${item.kind}:${item.path ?? item.name}`

export const searchGatewayCatalog = (
  text: string,
  limit: number,
  enabledIds: ReadonlySet<string>,
  tools: ReadonlyArray<{ server: CatalogServer; tool: Tool }>,
  skills: ReadonlyArray<SkillEntry>
) => {
  const query = searchQuery(text)
  const globals = SANDBOX_GLOBALS.filter(
    (global) => global.gate === undefined || enabledIds.has(global.gate)
  )
  const candidates = [
    ...tools.map(({ server, tool }) => toolSearchItem(server, tool, query)),
    ...skills.map((skill) => skillSearchItem(skill, query)),
    ...globals.map((global) => globalSearchItem(global, query))
  ]
  const ranked = candidates
    .filter((item) => query.normalized.length === 0 || item.score > 0)
    .toSorted(
      (left, right) => right.score - left.score || searchKey(left).localeCompare(searchKey(right))
    )
  return {
    items: ranked.slice(0, Math.max(1, Math.min(limit, 50))),
    total: ranked.length,
    workflow:
      "Choose a match. A tool: inspect it with machine.tools.describe.tool({ path }), then call machine.tools[path](args); a Codevisor tool (server codevisor) is a global instead: call it as its path reads, like agents.start(args), adding machine to run it on another machine. A skill: read it with the skills tool. A global: use it as its signature shows. Do not stop after discovery when the user asked for an action or answer."
  }
}
