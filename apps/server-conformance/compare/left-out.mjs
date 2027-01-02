const MOMENT = "a moment in the run"
const PLACE = "a place in the sidebar, made from the moment"
const DRAWN = "a word drawn at random for a workspace or folder without a name"
const PICTURE = "two encoders write the same picture in other bytes, app/bot-pictures compares them"
const UNKNOWN_TOOLS =
  "without such a tool server the TypeScript server says 500, and Blood says 404, as it should"
const COUNTED =
  "counts every notice, and an unchanged queue may be told once more when a turn just starts"
const TOLD_TWICE =
  "an agent's state is told once more when its version is found a moment after the start"
const IN_BACKGROUND = "comes whenever a check in the background ends"
const HOW_LONG = "how long it took"
const TEXT = "both refuse the body with the same status, in their own words"

const named = (reason, names) => Object.fromEntries(names.map((name) => [name, reason]))

const inRoute = {
  "/v1/auth/connection-token": {
    ".token": "a secret that the server makes up",
    ".createdAt": MOMENT
  },
  "/v1/bot-mascots/animation": { ".body": PICTURE },
  "/v1/bot-mascots/image": { ".body": PICTURE },
  "/v1/browser-use/extension/archive": { ".body": "the archive holds the moment it was packed" },
  "/v1/capabilities": { ".lastCheckedAt": MOMENT },
  "/v1/harnesses": named(MOMENT, [".lastCheckedAt", ".checkedAt"]),
  "/v1/cloud/local-network": {
    ".permission": "what macOS allows this very program, which it asks for each one"
  },
  "/v1/harnesses/:id/agent-sessions": { ".sessionId": "made up by the agent's own program" },
  "/v1/harnesses/:id/accounts": { ".lastCheckedAt": MOMENT },
  "/v1/events/cursor": { ".cursor": TOLD_TWICE },
  "/v1/health": named("made up at every start", [".bootId", ".processId"]),
  "/v1/mcps": { ".updatedAt": MOMENT },
  "/v1/mcps/:id/machine-state": { ".updatedAt": MOMENT },
  "/v1/mcps/:id/tools": { ".status": UNKNOWN_TOOLS },
  "/v1/navigation": { ".handle": DRAWN, ".retiredAt": MOMENT, ".eventCursor": TOLD_TWICE },
  "/v1/restart/drain": { ".startedAt": MOMENT },
  "/v1/storage": { ".freeBytes": "what the disk has left at that moment" },
  "/v1/updates/run": { ".startedAt": MOMENT },
  "/v1/workspace-snapshot": { ".handle": DRAWN, ".retiredAt": MOMENT },
  "/v1/workspaces": { ".handle": DRAWN }
}

const afterChanges = {
  ...named(MOMENT, [
    ".archivedAt",
    ".bumpedAt",
    ".checkedAt",
    ".createdAt",
    ".endedAt",
    ".lastCheckedAt",
    ".retiredAt",
    ".scheduledAt",
    ".sentAt",
    ".sidebarStateChangedAt",
    ".startedAt",
    ".updatedAt",
    ".wallMs",
    ".workingStartedAt",
    "_at",
    ".ts_wall"
  ]),
  ...named(PLACE, [".sidebarPosition", ".sidebar_position", ".sidebarOrder.position"]),
  ...named(DRAWN, [".handle"]),
  ...named(COUNTED, [
    ".cursor",
    ".eventCursor",
    ".revision",
    ".statePosition",
    ".stateRevision",
    ".textPosition",
    ".textRevision",
    ".turn_end_revision"
  ]),
  ...named(TOLD_TWICE, [".timestamp.counter", ".ts_counter"]),
  ".events.harness.lifecycle.updated": IN_BACKGROUND,
  ".durationMs": HOW_LONG,
  ".change.at": MOMENT,
  ".like.at": MOMENT,
  ".freeBytes": "what the disk has left at that moment",
  ".project.created[].payload.isScratch":
    "Blood says it in this event too, the TypeScript server only in what the routes answer"
}

const afterMistakes = { ...afterChanges, ".error": TEXT }

const inMistakes = {
  "DELETE /v1/mcps/:id": { ".status": UNKNOWN_TOOLS },
  "POST /v1/auth/pairing-token": { ".token": "a secret that the server makes up" },
  "POST /v1/mcps/:id/connect": { ".status": UNKNOWN_TOOLS },
  "POST /v1/mcps/:id/oauth-disconnect": { ".status": UNKNOWN_TOOLS },
  "POST /v1/mcps/:id/oauth-start": { ".status": UNKNOWN_TOOLS },
  "POST /v1/sessions/:id/prompt": {
    ".status": "one looks for the chat first, the other at the body"
  }
}

const tableRows = {
  transcript_entries: { ".position": COUNTED },
  setup_state: {
    ".text_length": "counts git's own progress too, which comes only when it is slow"
  },
  auth_tokens: { ".token_hash": "a secret that the server makes up" }
}

const inAnyOrder = named("what several things did at once, whose order nobody promises", [
  ".payload.checkouts",
  ".payload.deleted",
  ".payload.panes",
  ".payload.projects",
  ".payload.sessions",
  ".payload.workspaces"
])
const PLACE_OF_A_PANE = /^[0-9a-f]{46}$/

const arePlaces = (one, other) => [one, other].every((value) => PLACE_OF_A_PANE.test(value))

const EVENTS_OF_A_KIND = /^\.events\.[^[\]]+$/

const onlyKinds = {
  "/v1/machine/stats": "what the processor and the memory do at that moment"
}

export const tablesLeftOut = {
  events: "compared change by change, as apps hear them",
  harness_update_state: "what was looked up at the start, and when",
  session_events: "compared chat by chat, without the numbers",
  setup_text_chunks: "the lines of a setup, compared as apps hear them",
  instance_meta: "the secrets and the moments of this folder",
  sync_watermarks: "how much was tidied up so far, which goes on all the time"
}

export const firstTable = "chat_items"

const GITS_PROGRESS = /^Updating files: +\d+%/

export const isGitsProgress = ({ payload }) => GITS_PROGRESS.test(payload?.line ?? "")

export const rulesFor = (twins) => ({
  reading: (route) => rules(twins, inRoute[route]),
  changes: (route) => rules(twins, { ...inRoute[route], ...afterChanges }),
  events: rules(twins, afterChanges),
  mistakes: (route) => rules(twins, { ...afterMistakes, ...inMistakes[route] }),
  rows: (table) => rules(twins, { ...afterChanges, ...tableRows[table] })
})

export const comparesOnlyKinds = (route) => onlyKinds[route] !== undefined

export const kindsOf = (value) => {
  if (Array.isArray(value)) return value.slice(0, 1).map(kindsOf)
  if (typeof value !== "object" || value === null) return typeof value
  return Object.fromEntries(Object.entries(value).map(([name, one]) => [name, kindsOf(one)]))
}

function rules(twins, names = {}) {
  return {
    twins,
    arePlaces,
    leftOut: (path) => among(names, path),
    inAnyOrder: (path) => EVENTS_OF_A_KIND.test(path) || among(inAnyOrder, path)
  }
}

function among(ends, path) {
  return Object.keys(ends).some((end) => path.endsWith(end))
}
