import { codevisorSandboxSignatures } from "@codevisor/automation/code-execution"

import { DESCRIPTION_GUIDANCE, type BuiltinSkill } from "./mcp-gateway-skills.js"

export const CLOUD_SKILL_NAMES = [
  "browser-use",
  "computer-use",
  "codevisor",
  "codevisor-agents",
  "codevisor-machines",
  "codevisor-clients",
  "codevisor-plugins"
] as const

const callingTools = [
  "## Calling a tool",
  "You reach Codevisor through Codevisor Cloud, which runs no tools itself: `machines.current` is Codevisor Cloud, and every tool runs on one of the user's machines.",
  [
    '1. Pick the machine: `(await machines.list()).items` lists them with `online`, and `await machines.get("macbook")` gets one by name or id.',
    '2. Find the tool with `await machine.tools.search({ query: "<intent>" })`, or search every online machine with `await machines.current.tools.search({ query, machines: "all" })`.',
    "3. Check its inputs with `await machine.tools.describe.tool({ path })`.",
    "4. Call the exact returned path: `await machine.tools[path](args)` or `machine.tools.<server>.<tool>(args)`."
  ].join("\n"),
  [
    "```js",
    ";async () => {",
    '  const machine = await machines.get("macbook")',
    '  const hits = await machine.tools.search({ query: "open linear issues" })',
    "  return hits.items",
    "}",
    "```"
  ].join("\n"),
  "Codevisor's own tools are globals instead, such as `agents.start(args)` and `plugins.list()`. Those that act on one machine need `machine` (an id or name); the account-wide ones (plugins, sandboxes, machines) take none.",
  "The capability skills were written for a chat on a machine and use `machines.current`; use the machine you picked instead.",
  'Call `status("…")` before slow steps so the user sees progress.'
].join("\n\n")

const backgroundJobs = [
  "## The `timeout_ms` argument and background jobs",
  '`timeout_ms` (default 120000, maximum 600000) is how long the call waits for your code. Nothing is cancelled when it passes: the code keeps running as a background job, and the call returns `{ status: "running", jobId, running, progress, logs, next }` instead of a result. Waits such as `agents.wait`, `jobs.wait`, and Computer Use `waitFor` shorten themselves to fit the budget that is left and return `timedOut`, so your code can still return what it has.',
  [
    "- Nothing wakes you when a job finishes. `jobs.wait({ jobId })` waits within that call's budget (call it again to keep waiting), and `jobs.get({ jobId })` reads the job now.",
    "- `jobs.cancel({ jobId })` stops a job, and `jobs.list()` shows your jobs.",
    "- Jobs stop after 30 minutes and end if Codevisor Cloud restarts.",
    "- When a machine goes offline mid-call, that call fails with `MachineUnavailableError`; the tool may or may not have completed."
  ].join("\n")
].join("\n\n")

const otherAgents = [
  "## Other agents",
  'Read `codevisor-agents` before starting a Codevisor agent. `agents.start` needs `machine`, `harness` (from `harnesses.list({ machine })`), and `project` or `checkout: "none"`. Wait for its reply with `agents.wait`, and archive it with `agent.archive()` once its work is done.'
].join("\n\n")

const capabilitySkills = [
  "## Skills for each capability",
  "Read the skill for a capability (call the `skills` tool with its name) before using it.",
  [
    "- Browser: read `browser-use`.",
    "- Desktop apps and screen recording: read `computer-use`.",
    "- Codevisor: read `codevisor`, then `codevisor-agents`, `codevisor-machines`, `codevisor-clients`, or `codevisor-plugins`."
  ].join("\n")
].join("\n\n")

const commonMistakes = [
  "## Common mistakes",
  [
    "- Calling a machine's tool on `machines.current`. Codevisor Cloud has none; pick a machine.",
    "- Guessing a tool path or argument names. Search, then `describe.tool`, then call the returned path.",
    "- Reaching for `fetch`, `setTimeout`, or `crypto`. The isolate has none of them; use a machine's tools."
  ].join("\n")
].join("\n\n")

export const cloudExecuteSkill: BuiltinSkill = {
  name: "execute",
  summary:
    "Use before your first `execute` call, or when unsure how to pick a machine, find tools, set timeouts, or read jobs",
  load: async () =>
    [
      "# execute",
      "Each call runs one async arrow function of sandboxed JavaScript or TypeScript. The isolate has no filesystem, network, process environment, or credentials: every capability is a tool on one of the user's machines.",
      callingTools,
      ["## The `description` argument", DESCRIPTION_GUIDANCE].join("\n\n"),
      backgroundJobs,
      otherAgents,
      capabilitySkills,
      commonMistakes,
      `## Sandbox globals\n\n\`\`\`ts\n${codevisorSandboxSignatures}\n\`\`\``
    ].join("\n\n")
}
