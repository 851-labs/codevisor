import { readFile } from "node:fs/promises"
import { join } from "node:path"

import type { ComposerSkill } from "@codevisor/api"
import { codevisorSandboxSignatures } from "@codevisor/automation/code-execution"
import { parseFrontmatter, RESERVED_SKILL_NAMES } from "@codevisor/skills"

import { errorMessage } from "./mcp-support.js"

export interface SkillSource {
  readonly list: () => Promise<{
    readonly skills: ReadonlyArray<{
      readonly directoryName: string
      readonly name: string
      readonly description?: string | undefined
    }>
  }>
  readonly document: (directoryName: string) => Promise<
    | {
        readonly content: string
        readonly path: string
        readonly files: ReadonlyArray<string>
      }
    | undefined
  >
  readonly subscribe: (listener: () => void) => () => void
}

export interface PackagedSkill {
  readonly name: string
  readonly summary: string
  readonly path: string
  readonly composer?: string
}

export interface SkillContext {
  readonly enabledIds: ReadonlySet<string>
}

export interface BuiltinSkill {
  readonly name: string
  readonly summary: string
  readonly composer?: string
  readonly gate?: string
  readonly load: (context: SkillContext) => Promise<string>
}

export interface SkillEntry {
  readonly name: string
  readonly summary: string
  readonly builtin: boolean
  readonly composer?: string
  readonly read: () => Promise<string | undefined>
  readonly readFile?: (path: string) => Promise<string | undefined>
}

export const DESCRIPTION_GUIDANCE = [
  "`description` is the label the user sees for this run. Write a short, plain-text, present-tense phrase that starts with a verb and names what the code does (at most 80 characters; longer labels are cut).",
  'Good: "Find open Linear issues assigned to me", "Build the macOS app on MacBook", "Create an agent for each failing test".',
  'Bad: "Running code" (says nothing), "I\'ll search Linear for your issues" (not a verb-first label), "`linear.list_issues` + filter()" (code, not prose).'
].join("\n")

const stripFrontmatter = (raw: string): string => {
  try {
    return parseFrontmatter(raw).content.trim()
  } catch {
    return raw.trim()
  }
}

export const packagedSkill = (
  skill: {
    readonly name: string
    readonly summary: string
    readonly path: () => string
    readonly composer?: string | undefined
  },
  gate?: string
): BuiltinSkill => ({
  name: skill.name,
  summary: skill.summary,
  ...(skill.composer === undefined ? {} : { composer: skill.composer }),
  ...(gate === undefined ? {} : { gate }),
  load: async () => stripFrontmatter(await readFile(skill.path(), "utf8"))
})

const CAPABILITY_SKILLS: ReadonlyArray<{ readonly gate: string; readonly line: string }> = [
  { gate: "browser", line: "- Browser: read `browser-use`." },
  { gate: "computer", line: "- Desktop apps and screen recording: read `computer-use`." },
  {
    gate: "codevisor",
    line: "- Codevisor: read `codevisor`, then `codevisor-agents`, `codevisor-bots`, `codevisor-machines`, `codevisor-clients`, `codevisor-events`, or `codevisor-plugins`."
  },
  {
    gate: "feed",
    line: "- The user's feed, where you post what you finished: read `codevisor-feed`."
  },
  {
    gate: "bot",
    line: "- Talking to the user (you are a bot; they only see what you send): read `codevisor-messages`."
  }
]

export const executeSkill: BuiltinSkill = {
  name: "execute",
  summary:
    "Use before your first `execute` call, or when unsure how to find tools, set timeouts, or read jobs",
  load: async ({ enabledIds }) => {
    const sections = [
      "# execute",
      "Each call runs one async arrow function of sandboxed JavaScript or TypeScript. The isolate has no filesystem, network, process environment, or credentials: every capability is a tool.",
      [
        "## Calling a tool",
        [
          '1. Pick the machine: `machines.current` is the one this chat runs on, and `await machines.get("macbook")` is another of the user\'s machines.',
          '2. Find the tool with `await machine.tools.search({ query: "<intent>" })`.',
          "3. Check its inputs with `await machine.tools.describe.tool({ path })`.",
          "4. Call the exact returned path: `await machine.tools[path](args)` or `machine.tools.<server>.<tool>(args)`."
        ].join("\n"),
        [
          "```js",
          ";async () => {",
          "  const machine = machines.current",
          '  const hits = await machine.tools.search({ query: "open linear issues" })',
          "  return hits.items",
          "}",
          "```"
        ].join("\n"),
        'Codevisor\'s own tools are globals instead, such as `agents.start(args)` and `plugins.list()`. Those that act on one machine take an optional `machine` (an id or name; default: this one); the rest take none. Search finds them too, with `path` like `"agents.start"`.',
        'Call `status("…")` before slow steps so the user sees progress. Other agents go through `agents` (read `codevisor-agents`).'
      ].join("\n\n"),
      ["## The `description` argument", DESCRIPTION_GUIDANCE].join("\n\n"),
      [
        "## The `timeout_ms` argument and background jobs",
        '`timeout_ms` (default 120000, maximum 600000) is how long the call waits for your code. Nothing is cancelled when it passes: the code keeps running as a background job, and the call returns `{ status: "running", jobId, running, progress, logs, outputPath, next }` instead of a result. Waits such as `agents.wait`, `jobs.wait`, and Computer Use `waitFor` shorten themselves to fit the budget that is left and return `timedOut`, so your code can still return what it has.',
        'When you get a job handle, prefer ending your turn: Codevisor sends you a hidden `<codevisor-event type="execution.job_finished">` message with the job\'s result when it finishes, even if your harness would not otherwise wake up.',
        [
          "- `jobs.wait({ jobId })` waits within that call's budget, and `jobs.get({ jobId })` reads the job now. Reading a finished result either way means no event is sent.",
          "- `jobs.cancel({ jobId })` stops a job, and `jobs.list()` shows your jobs.",
          "- `outputPath` is a log file on this machine with live `status()` text, console output, tool calls, and the final result.",
          "- Jobs stop after 30 minutes and don't survive a server restart."
        ].join("\n")
      ].join("\n\n"),
      [
        "## Skills for each capability",
        "Read the skill for a capability (call the `skills` tool with its name) before using it.",
        [
          ...CAPABILITY_SKILLS.filter((skill) => enabledIds.has(skill.gate)).map(
            (skill) => skill.line
          ),
          "- Sending files, screenshots, or recordings to the user: read `attaching-files`."
        ].join("\n")
      ].join("\n\n")
    ]
    if (enabledIds.has("codevisor")) {
      sections.push(
        [
          "## Other agents",
          "Never use your harness's built-in subagents (a Task or Agent tool, spawn_agent, and the like), even if your harness still offers them. Read `codevisor-agents` before starting a Codevisor agent.",
          [
            '- A Codevisor agent in your own workspace (`agents.start({ checkout: "shared", … })`) fits quick, scoped help with your current task: research, reading code, a review, a small piece of the same change. Archive it with `agent.archive()` once you have its reply.',
            '- An agent in a new worktree (`checkout: "worktree"`), on this machine or any other (`machine`), fits separate work that ends in its own branch or PR. Archive it with `agent.archive()` when its work is done.',
            "- When the user asks you to archive your own workspace, call `workspace.archive()`: it happens after your turn ends, like the user's own archive."
          ].join("\n")
        ].join("\n\n"),
        [
          "## Plugins",
          "Plugin and event tools are the `plugins` and `events` globals.",
          [
            "- When the user asks for something a service or app could do, call `plugins.search`, then `plugins.describe` to confirm its exact tools and events, then `plugins.request_setup` if it isn't ready. It shows a setup card and returns at once; a hidden `plugin.setup_finished` event wakes you when the user finishes, so end your turn instead of waiting.",
            "- Never claim a capability that `plugins.describe` doesn't list.",
            "- To react to outside events (a new email, an alert), call `events.topics`, check a CEL filter with `events.preview`, then `events.subscribe`, and read its `explained` back to the user.",
            '- When the user wants something done later or on a schedule (a reminder, "check back in an hour", every weekday at 9), don\'t do it now: subscribe to the built-in Clock and end your turn. Read `codevisor-events`.'
          ].join("\n")
        ].join("\n\n")
      )
    }
    sections.push(
      [
        "## Common mistakes",
        [
          "- Guessing a tool path or argument names. Search, then `describe.tool`, then call the returned path.",
          "- Polling a job handle in a loop. End your turn and let `execution.job_finished` arrive.",
          "- Reaching for `fetch`, `setTimeout`, or `crypto`. The isolate has none of them; use a machine's tools."
        ].join("\n")
      ].join("\n\n"),
      `## Sandbox globals\n\n\`\`\`ts\n${codevisorSandboxSignatures}\n\`\`\``
    )
    return sections.join("\n\n")
  }
}

const savedSkillEntries = (
  source: SkillSource,
  skills: Awaited<ReturnType<SkillSource["list"]>>["skills"]
): ReadonlyArray<SkillEntry> =>
  skills
    .filter((skill) => !RESERVED_SKILL_NAMES.has(skill.directoryName))
    .map((skill) => ({
      builtin: false,
      name: skill.directoryName,
      read: async () => {
        const document = await source.document(skill.directoryName)
        if (document === undefined) return undefined
        const body = stripFrontmatter(document.content)
        if (document.files.length === 0) return body
        return [
          body,
          `Skill folder: ${document.path}`,
          `Supporting files (relative to the skill folder; read one with this tool's \`file\` argument, or open it with your file tools): ${document.files.join(", ")}`
        ].join("\n\n")
      },
      readFile: async (path) => {
        const document = await source.document(skill.directoryName)
        if (document === undefined || !document.files.includes(path)) return undefined
        return readFile(join(document.path, path), "utf8")
      },
      summary: skill.description ?? skill.name,
      ...(skill.description === undefined ? {} : { composer: skill.description })
    }))

export const skillEntries = async (
  builtins: ReadonlyArray<BuiltinSkill>,
  context: SkillContext,
  source: SkillSource | undefined
): Promise<ReadonlyArray<SkillEntry>> => {
  const visible = builtins.filter(
    (skill) => skill.gate === undefined || context.enabledIds.has(skill.gate)
  )
  let saved: ReadonlyArray<SkillEntry>
  if (source === undefined) saved = []
  else saved = savedSkillEntries(source, (await source.list()).skills)
  return [
    ...visible.map((skill) => ({
      builtin: true,
      name: skill.name,
      read: () => skill.load(context),
      summary: skill.summary,
      ...(skill.composer === undefined ? {} : { composer: skill.composer })
    })),
    ...saved
  ]
}

export const composerSkills = (entries: ReadonlyArray<SkillEntry>): ReadonlyArray<ComposerSkill> =>
  entries.flatMap((entry): ReadonlyArray<ComposerSkill> => {
    if (entry.builtin && entry.composer === undefined) return []
    return [
      {
        builtin: entry.builtin,
        name: entry.name,
        ...(entry.composer === undefined ? {} : { description: entry.composer })
      }
    ]
  })

const DESCRIPTION_BUDGET = 1_900
const SUMMARY_LIMIT = 100

const summaryLine = (entry: SkillEntry): string => {
  const summary = entry.summary.replaceAll(/\s+/g, " ").trim()
  return `- ${entry.name} — ${
    summary.length > SUMMARY_LIMIT ? `${summary.slice(0, SUMMARY_LIMIT - 1)}…` : summary
  }`
}

export const skillsToolDescription = (entries: ReadonlyArray<SkillEntry>): string => {
  const lines = [
    "How-to guides for the `execute` tool, plus the user's saved skills. Before using a capability, call this tool with that skill's name and follow it. Call it with no name to list every skill.",
    "",
    ...entries.filter((entry) => entry.builtin).map(summaryLine)
  ]
  const saved = entries.filter((entry) => !entry.builtin)
  if (saved.length === 0) return lines.join("\n")
  lines.push("", "The user's skills:")
  let length = lines.join("\n").length
  for (const [index, entry] of saved.entries()) {
    const line = summaryLine(entry)
    const remaining = saved.length - index
    const more = `- …and ${remaining} more (call with no name)`
    const reserve = remaining > 1 ? more.length + 1 : 0
    if (length + line.length + 1 + reserve > DESCRIPTION_BUDGET) {
      lines.push(more)
      break
    }
    lines.push(line)
    length += line.length + 1
  }
  return lines.join("\n")
}

export interface SkillsToolResult {
  readonly text: string
  readonly isError: boolean
}

export const skillsToolResult = async (
  entries: ReadonlyArray<SkillEntry>,
  name: string | undefined,
  file?: string
): Promise<SkillsToolResult> => {
  const index = entries.map((entry) => `- ${entry.name} — ${entry.summary}`).join("\n")
  if (name === undefined || name.trim() === "") {
    return { isError: false, text: `Skills (call this tool with a name to read one):\n${index}` }
  }
  const wanted = name.trim()
  const entry = entries.find((candidate) => candidate.name === wanted)
  if (entry === undefined) return unknownSkill(wanted, index)

  const path = file?.trim() ?? ""
  try {
    if (path === "") return (await skillText(entry.read())) ?? unknownSkill(wanted, index)
    return (await skillText(skillFile(entry, path))) ?? unknownFile(wanted, path)
  } catch (cause) {
    return { isError: true, text: `Couldn't read ${wanted}: ${errorMessage(cause)}` }
  }
}

const skillText = async (
  text: Promise<string | undefined>
): Promise<SkillsToolResult | undefined> => {
  const value = await text
  if (value === undefined) return undefined
  return { isError: false, text: value }
}

const skillFile = (entry: SkillEntry, path: string): Promise<string | undefined> => {
  if (entry.readFile === undefined) {
    throw new Error("it has no supporting files to read")
  }
  return entry.readFile(path)
}

const unknownSkill = (wanted: string, index: string): SkillsToolResult => ({
  isError: true,
  text: `No skill named "${wanted}". Available skills:\n${index}`
})

const unknownFile = (wanted: string, path: string): SkillsToolResult => ({
  isError: true,
  text: `The ${wanted} skill has no file "${path}".`
})
