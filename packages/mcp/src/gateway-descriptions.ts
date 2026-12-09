export const BUILTIN_CAPABILITIES: Record<string, string> = {
  browser:
    "Browser: a real web browser. Open any site, sign in, click, fill in forms, read live pages.",
  computer: "Desktop: see and control the apps on this Mac, and record the screen.",
  codevisor:
    "Codevisor: start other agents, use the user's other machines, control the Codevisor app."
}

export interface ExternalClient {
  readonly name: string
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
