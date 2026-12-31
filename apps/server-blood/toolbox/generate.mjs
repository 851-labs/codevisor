import { readFileSync, writeFileSync } from "node:fs"
import { join, resolve } from "node:path"
import { fileURLToPath } from "node:url"

const PIECE_LENGTH = 32_000
const GATES = ["browser", "computer", "codevisor", "feed", "bot"]
const DESCRIPTION = "{{description}}"

const folder = fileURLToPath(new URL(".", import.meta.url))
const repo = resolve(folder, "../../..")
const automation = (name) => import(join(repo, "packages/automation/dist", `${name}.js`))
const mcp = (name) => import(join(repo, "packages/mcp/dist", `${name}.js`))

const { feedToolDefinitions } = await automation("codevisor-feed-tools")
const [api, provider, schemas, aliases, globals, scopes, browser, computer] = await Promise.all(
  [
    "codevisor-api-tools",
    "codevisor-provider",
    "codevisor-tool-schema",
    "codevisor-tool-aliases",
    "code-executor-globals",
    "codevisor-tool-scopes",
    "browser-use-tools",
    "computer-use-tools"
  ].map(automation)
)
const { jsonSchema } = await import(join(repo, "packages/api/dist/index.js"))
const [skills, skillCatalog, descriptions, gatewayTools] = await Promise.all(
  ["mcp-gateway-skills", "gateway-skill-catalog", "gateway-descriptions", "gateway-tools"].map(mcp)
)

const codevisor = provider.makeCodevisorProvider(
  () => "",
  async () => ""
)

const bodyNames = ({ body }) =>
  body === undefined ? undefined : Object.keys(jsonSchema(body).properties ?? {})

const request = (spec) => ({
  name: spec.name,
  method: spec.method,
  path: spec.path,
  body: bodyNames(spec),
  isWrapped: spec.wrappedBody,
  query: spec.query?.map(({ name }) => name),
  response: spec.response,
  confirm: spec.confirm,
  wait: spec.budgetedWait,
  agentVerb: spec.agentVerb,
  arguments: Object.fromEntries(
    schemas.pathParameterNames(spec.path).map((name) => [
      name,
      {
        name: schemas.pathArgumentName(spec, name),
        default: schemas.callerDefault(spec, name)
      }
    ])
  )
})

const load = (gates) => skills.executeSkill.load({ enabledIds: new Set(gates) })

const gatedLines = async () => {
  const lines = (await load(GATES)).split("\n").map((text) => ({ text, gates: [] }))
  for (const gate of GATES) {
    const without = (await load(GATES.filter((other) => other !== gate))).split("\n")
    markMissing(lines, without, gate)
  }
  await checkGated(lines)
  return lines.map(({ text, gates }) => (gates.length === 0 ? { text } : { text, gates }))
}

const markMissing = (lines, without, gate) => {
  let missing = lines.length - without.length
  let at = 0
  for (const line of lines) {
    if (missing > 0 && line.text !== without[at]) {
      line.gates.push(gate)
      missing -= 1
    } else at += 1
  }
}

const checkGated = async (lines) => {
  for (let mask = 0; mask < 2 ** GATES.length; mask += 1) {
    const open = GATES.filter((_, bit) => (mask >> bit) % 2 === 1)
    const shown = lines.filter(({ gates }) => gates.every((gate) => open.includes(gate)))
    if (shown.map(({ text }) => text).join("\n") !== (await load(open))) {
      throw new Error(`The execute skill can't be split by ${open.join(", ") || "nothing"}`)
    }
  }
}

const skillBody = (path) => {
  const text = readFileSync(join(repo, path), "utf8")
  return text.replace(/^---\n[^]*?\n---\n/, "").trim()
}

const automationSkill = ({ name, summary, gate, composer }) => ({
  name,
  summary,
  gate,
  composer,
  text: skillBody(`packages/automation/resources/automation-skills/${name}/SKILL.md`)
})

const packagedSkills = async () => {
  const { attachingFilesSkill } = await import(join(repo, "packages/skills/dist/index.js"))
  const { pluginAuthoringSkill } = await import(join(repo, "packages/plugins/dist/index.js"))
  return [attachingFilesSkill(), pluginAuthoringSkill()].map(
    ({ name, summary, composer, path }) => ({
      name,
      summary,
      composer,
      text: skillBody(path.slice(repo.length + 1))
    })
  )
}

const offeredTools = () => {
  const offered = []
  const server = {
    registerTool: (name, { description, inputSchema, annotations }) => {
      offered.push({
        name,
        description,
        inputSchema: inputSchema["~standard"].jsonSchema.input({ target: "draft-2020-12" }),
        annotations
      })
    }
  }
  gatewayTools.registerGatewayTools(server, {
    executeDescription: DESCRIPTION,
    skillsDescription: DESCRIPTION
  })
  return offered
}

const names = codevisor.tools.map(({ name }) => name)
const toolbox = {
  codevisorTools: codevisor.tools,
  iosTools: provider.iosToolDefinitions,
  feedTools: feedToolDefinitions,
  browserTools: browser.browserUseTools,
  computerTools: computer.computerUseTools,
  requests: Object.fromEntries(api.CODEVISOR_API_TOOLS.map((spec) => [spec.name, request(spec)])),
  aliases: Object.fromEntries(aliases.CODEVISOR_TOOL_ALIASES),
  botTools: [...api.CODEVISOR_BOT_TOOL_NAMES],
  scopes: scopes.codevisorToolScopes(names),
  globals: globals.SANDBOX_GLOBALS,
  capabilities: { ...descriptions.BUILTIN_CAPABILITIES, feed: descriptions.FEED_CAPABILITY },
  offeredTools: offeredTools(),
  executeSkill: {
    name: skills.executeSkill.name,
    summary: skills.executeSkill.summary,
    lines: await gatedLines()
  },
  skills: [...skillCatalog.AUTOMATION_SKILLS.map(automationSkill), ...(await packagedSkills())]
}

const text = JSON.stringify(toolbox)
const pieces = text.match(new RegExp(`[^]{1,${PIECE_LENGTH}}`, "gu"))
const constant = (piece, at) => `priv const PIECE_${at}: str = r######"${piece}"######`

writeFileSync(
  join(folder, "contents.blood"),
  `namespace server.toolbox

fn contents() -> str {
    let text = std.bytes.Bytes.new()
${pieces.map((_, at) => `    text.push_str(PIECE_${at})`).join("\n")}
    text.into_str_lossy()
}

${pieces.map(constant).join("\n")}
`
)
for (const [name, value] of Object.entries(toolbox)) {
  console.log(`${name}: ${JSON.stringify(value).length}`)
}
