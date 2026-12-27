import { validateFlags } from "../desktop/dev-settings.mjs"
import { activityTarget } from "./activity.mjs"
import { sharedFlags } from "./frame-actions.mjs"

const allowed = new Set([
  ...sharedFlags,
  "variant",
  "no-build",
  "tab",
  "worked",
  "tools",
  "tool-result",
  "above-bottom",
  "inspector",
  "info",
  "sidebar-drawer",
  "draft-stdin"
])

export function validateToolResult(values, tokens) {
  const selected = values["tool-result"]
  if (selected == null) return
  if (tokens) validateFlags(tokens, "--tool-result", allowed)
  const conflict = Object.keys(values).some(
    (name) => values[name] !== undefined && !allowed.has(name)
  )
  const worktree =
    values.worktree === true ||
    (Array.isArray(values.worktree) && values.worktree.length === 1 && values.worktree[0])
  if (
    conflict ||
    !worktree ||
    !values.tab ||
    !values.worked ||
    !values.tools ||
    !Array.isArray(selected) ||
    selected.length !== 1 ||
    !/^(?:[1-9]|[1-5][0-9]|6[0-4])$/.test(selected[0])
  ) {
    throw new Error(
      "Use --tool-result once with --worktree, --tab, --worked, --tools and a child number from 1 to 64."
    )
  }
}

export async function frameActivity(values, frame, open) {
  const hits = frame.page.lines?.filter(
    (line) => !line.user && line.detail?.split(":")[2] === values.worked
  )
  if (hits?.length !== 1) throw new Error("Choose an assistant turn in the selected chat.")
  const route = hits[0].detail
  const target = activityTarget(route)
  if (target.chat !== frame.page.route || route.split(":").length !== 4)
    throw new Error("Choose the activity in the selected chat.")
  const activity = await open(route)
  if (!activity.ok || activity.route !== route)
    throw new Error("The requested activity is unavailable.")
  frame.activity = activity
  if (!values.tools) return
  const calls = activity.steps?.flatMap((step) => step.labels ?? [])
  if (!calls?.length) throw new Error("This activity has no grouped tools.")
  frame.tools = true
  if (!values["tool-result"]) return
  const child = Number(values["tool-result"][0])
  const ticket = calls[child - 1]?.result
  if (
    !ticket?.startsWith(route + ":") ||
    calls.filter((call) => call.result === ticket).length !== 1
  )
    throw new Error("This tool has no available text result.")
  activityTarget(ticket)
  const result = await open(ticket)
  if (
    !result?.ok ||
    result.route !== ticket ||
    typeof result.output !== "string" ||
    !result.output ||
    Buffer.byteLength(result.output) > 8192
  )
    throw new Error("The requested tool result is unavailable.")
  frame.tool_result = {
    route: ticket,
    ok: true,
    output: result.output,
    truncated: !!result.truncated
  }
}
