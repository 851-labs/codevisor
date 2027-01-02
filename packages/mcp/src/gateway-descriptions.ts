export const BUILTIN_CAPABILITIES: Record<string, string> = {
  browser:
    "Browser: a real web browser. Open any site, sign in, click, fill in forms, read live pages.",
  computer: "Desktop: see and control the apps on this Mac, and record the screen.",
  codevisor:
    "Codevisor: start other agents, use the user's other machines, control the Codevisor app."
}

export const FEED_CAPABILITY =
  "Feed: the timeline the user follows all their agents on. When you finish or find something worth showing, post it there with a screenshot or video if it can be seen."

export interface ExternalClient {
  readonly name: string
}

export const SANDBOX_INSTRUCTION =
  "You work in a sandbox that pauses when nothing works in it: run long work through Codevisor's `exec` or as your own background command, never detached (`nohup`, `setsid`), because a pause ends that unnoticed."

export const gatewayInstructions = (
  pluginSkills: ReadonlyArray<string>,
  environment: Readonly<Record<string, string | undefined>> = process.env
): string | undefined => {
  const plugins = pluginInstructions(pluginSkills)
  if (environment["CODEVISOR_SANDBOX"] !== "1") return plugins
  return plugins === undefined ? SANDBOX_INSTRUCTION : `${SANDBOX_INSTRUCTION}\n\n${plugins}`
}

const PLUGIN_SKILL_BUDGET = 500
const SKILL_SEPARATOR = ", "

export const pluginInstructions = (names: ReadonlyArray<string>): string | undefined => {
  if (names.length === 0) return undefined

  const shown = compactSkillNames(names)
  const lines = [
    "For tasks a listed Codevisor plugin supports, first call `skills` with the exact plugin skill name. Use `execute` to check access and call the plugin. Skip local CLI and desktop checks unless the user requests them."
  ]
  if (shown.length > 0) lines.push(`Enabled plugin skills\n${shown.join(SKILL_SEPARATOR)}`)
  if (shown.length < names.length) lines.push("Call `skills` without a name for the full list.")
  return lines.join("\n")
}

const compactSkillNames = (names: ReadonlyArray<string>): string[] => {
  const shown: string[] = []
  let remaining = PLUGIN_SKILL_BUDGET
  for (const name of names.toSorted()) {
    if (!/^[\w-]+:[\w.-]+$/.test(name)) continue
    if (name.length > remaining) continue
    shown.push(name)
    remaining -= name.length + SKILL_SEPARATOR.length
  }
  return shown
}

export const executeToolDescription = (inventory: string, client?: ExternalClient): string =>
  [
    `Sandboxed TypeScript runtime for using tools like:\n${inventory}`,
    'Before writing code, call the `skills` tool with name "execute" for how to use this tool.',
    ...(client === undefined ? [] : [externalClientGuidance(client)])
  ].join("\n\n")

const externalClientGuidance = (client: ExternalClient): string =>
  `You reach Codevisor from ${client.name}, outside Codevisor, so you have no Codevisor chat and nothing reaches you as a hidden <codevisor-event> message. ` +
  "Where a skill or tool says to end your turn and wait for one, poll instead: agents.wait or agents.status for agents you start, jobs.wait for a job handle. " +
  'agents.start needs harness (from harnesses.list), and project or checkout: "none" unless codevisor mcp was started with --project.'

const CLOUD_CAPABILITIES = ["browser", "computer", "codevisor"] as const

export const cloudExecuteDescription = (client: ExternalClient): string =>
  [
    `Sandboxed TypeScript runtime for using tools on the user's machines like:\n${CLOUD_CAPABILITIES.map((id) => `- ${BUILTIN_CAPABILITIES[id]}`).join("\n")}\n- Each machine's integrations and MCP servers: find them with machine.tools.search.`,
    'Before writing code, call the `skills` tool with name "execute" for how to use this tool.',
    `You reach Codevisor from ${client.name} through Codevisor Cloud, which runs no tools itself: pick one of the user's machines first. ` +
      "There is no Codevisor chat and nothing reaches you as a hidden <codevisor-event> message, so poll instead: agents.wait or agents.status for agents you start, jobs.wait for a job handle."
  ].join("\n\n")
