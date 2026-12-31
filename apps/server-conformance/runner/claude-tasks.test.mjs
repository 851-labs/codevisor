import { mkdtempSync, realpathSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import {
  assistant,
  began,
  idle,
  init,
  prose,
  reply,
  result,
  state,
  stopped,
  stream,
  system,
  text,
  toolResult,
  toolUse
} from "./claude-scripts.mjs"
import { isEnd, scenariosFor, sleepAWhile } from "./scenarios.mjs"

const { conversation, say, play } = scenariosFor("claude-code", {})

const outputs = realpathSync(mkdtempSync(join(tmpdir(), "claude-output-")))
const outputFile = (name, contents) => {
  const path = join(outputs, `${name}.output`)
  writeFileSync(path, contents)
  return path
}
const short = outputFile("short", "one\ntwo\nthree\n")
const long = outputFile("long", `${"x".repeat(99)}\n`.repeat(1000))
const missing = join(outputs, "missing.output")

const starting = (id, name, input) => [
  stream({
    type: "content_block_start",
    index: 1,
    content_block: { type: "tool_use", id, name, input: {} }
  }),
  stream({
    type: "content_block_delta",
    index: 1,
    delta: { type: "input_json_delta", partial_json: JSON.stringify(input) }
  }),
  assistant([toolUse(id, name, input)], { stop_reason: "tool_use" })
]
const inBackground = (task, path) =>
  `Command running in background with ID: ${task}. Output is being written to: ${path}. Go on.`
const serving = [
  init(),
  state("running"),
  began(),
  ...starting("t1", "Bash", { command: "serve", description: "Serve", run_in_background: true }),
  system("task_started", {
    task_id: "b1",
    tool_use_id: "t1",
    description: "Serve",
    task_type: "local_bash"
  }),
  toolResult("t1", [{ type: "text", text: inBackground("b1", short) }]),
  ...starting("t2", "Monitor", { command: "watch" }),
  system("task_started", {
    task_id: "b2",
    tool_use_id: "t2",
    description: "Watch",
    task_type: "local_bash"
  }),
  toolResult("t2", inBackground("b2", long)),
  system("task_started", {
    task_id: "b3",
    description: "Hidden",
    task_type: "local_bash",
    skip_transcript: true
  }),
  { wait: 400 },
  system("task_progress", { task_id: "b1", description: "Serve", summary: "Serving well" }),
  system("task_progress", { task_id: "b1", description: "Serve", summary: "Serving well" }),
  system("task_progress", { task_id: "b9", summary: "Who?" }),
  toolResult("t3", inBackground("b4", missing)),
  system("background_tasks_changed", {
    tasks: [
      { task_id: "b1", task_type: "local_bash", description: "Serving" },
      { task_id: "b2", task_type: "local_bash", description: "Watch" },
      { task_id: "b3", task_type: "local_bash", description: "Hidden" },
      { task_id: "b4", task_type: "local_bash", description: "Lost" }
    ]
  }),
  began("msg_2"),
  text("Serving"),
  stopped(),
  assistant([prose("Serving")], { id: "msg_2" }),
  result(),
  ...idle
]
const output = (side, task, lines) =>
  side.ask(side.agents.readTaskOutput(side.session, task, lines))
const sayAndSettle = async (side, words) => {
  const answer = await say(side, words)
  await side.untilQuiet()
  return answer
}
const stopTask = (side, task) => side.ask(side.agents.stopTask(side.session, task))

conversation(
  "runs commands in the background",
  {
    turns: { "": serving },
    responses: {
      stop_task: [
        {
          after: [
            system("task_updated", { task_id: "b1", patch: { status: "killed" } }),
            system("task_notification", { task_id: "b1", status: "stopped", summary: "Stopped" })
          ]
        },
        { error: "No such task" }
      ]
    }
  },
  async (side) => [
    await sayAndSettle(side, "Serve"),
    await output(side, "b1", 2),
    await output(side, "b1", 100),
    await output(side, "b2", 3),
    (await output(side, "b2", 5000)).value?.length,
    await output(side, "b4", 3),
    await output(side, "b9", 3),
    await stopTask(side, "b1"),
    await stopTask(side, "b9")
  ]
)

conversation(
  "is woken by finished tasks",
  {
    turns: {
      "": [
        ...serving,
        { wait: 400 },
        system("task_updated", { task_id: "b1", patch: { status: "completed" } }),
        system("task_notification", {
          task_id: "b1",
          status: "completed",
          summary: 'Said "<done>" & left',
          output_file: short
        }),
        system("task_updated", { task_id: "b2", patch: { status: "paused", description: "Wait" } }),
        system("task_notification", { task_id: "b2", status: "failed", summary: "Broke" }),
        { wait: 400 },
        state("running"),
        began("msg_3"),
        text("It finished"),
        stopped(),
        assistant([prose("It finished")], { id: "msg_3" }),
        result({ origin: { kind: "task-notification" } }),
        ...idle
      ]
    }
  },
  async (side) => {
    const answered = await say(side, "Serve")
    await side.untilEvent("the second end", isEnd, 2)
    return [answered]
  }
)

const fromTask = (more = {}) => result({ origin: { kind: "task-notification" }, ...more })

conversation(
  "waits for its own answer when a task reports",
  {
    turns: {
      "": [
        init(),
        state("running"),
        began(),
        text("Looking"),
        fromTask(),
        { wait: 60 },
        text(" further"),
        stopped(),
        assistant([prose("Looking further")]),
        { wait: 60 },
        state("idle")
      ]
    }
  },
  async (side) => [await say(side, "Go")]
)

conversation(
  "ends with a failed task at the end",
  {
    turns: {
      "": [
        init(),
        began(),
        text("Looking"),
        fromTask({ subtype: "error_max_budget_usd" }),
        state("idle")
      ]
    }
  },
  async (side) => [await say(side, "Go")]
)

const forked = (...ending) => [
  init(),
  state("running"),
  system("task_started", {
    task_id: "f1",
    description: "/deep-research",
    subagent_type: "general-purpose",
    prompt: "Research it",
    task_type: "local_agent"
  }),
  ...ending
]
const inFork = "forked-command-deep-research"
const forkWork = [
  assistant([prose("Reading")], { id: "msg_f1" }, { parent_tool_use_id: inFork }),
  assistant(
    [toolUse("f_t1", "Read", { file_path: "/tmp/x" })],
    { id: "msg_f2", stop_reason: "tool_use" },
    { parent_tool_use_id: inFork }
  ),
  toolResult("f_t1", "x", {}, { parent_tool_use_id: inFork })
]
const report = assistant([prose("The report")], { id: "synthetic" })
const answersAfter = {
  "The skill the user ran has finished in a subagent, and its report is the command output above. Answer the user with its results now, as you would after a subagent reports back. Don't run the skill again.":
    reply("Here is what it found", "msg_9")
}
const finished = (status) =>
  system("task_notification", { task_id: "f1", status, summary: "Researched" })

const forks = {
  "that reports": forked(...forkWork, finished("completed"), report, result()),
  "that fails": forked(...forkWork, finished("failed"), report, result(), ...idle),
  "that says nothing": forked(finished("completed"), result(), ...idle)
}
for (const [name, moves] of Object.entries(forks)) {
  conversation(
    `runs a skill in a sub-agent ${name}`,
    { turns: { "/deep-research": moves, ...answersAfter } },
    async (side) => [await say(side, "/deep-research")]
  )
}

const entry = (type, content) =>
  `${JSON.stringify({ type, uuid: "u", message: { id: "msg_m", role: type, content } })}\n`

conversation(
  "mirrors a sub-agent from its notes",
  {
    turns: { "/deep-research": [{ until: "Look" }], Look: [], ...answersAfter },
    files: { "home/.claude/projects/-other/notes.txt": "" }
  },
  async (side) => {
    const answered = say(side, "/deep-research")
    await sleepAWhile()
    await side.ask(side.agents.cancel(side.session))
    return [await answered]
  }
)

const mirroring = (base, session) => {
  const folder = `${base}/home/.claude/projects/-project/${session}/subagents`
  const file = `${folder}/agent-f1.jsonl`
  return { folder, file }
}

const said = (words) => (event) => event.payload?.content?.text === words

conversation(
  "shows a sub-agent's notes as they come",
  { turns: { "/deep-research": forked({ until: "Finish" }), Finish: [], ...answersAfter } },
  async (side) => {
    const { mkdirSync, appendFileSync } = await import("node:fs")
    const { folder, file } = mirroring(side.base, side.session)
    const answered = say(side, "/deep-research")
    await side.untilEvent("the row", ({ payload }) => payload?.toolCallId === inFork)
    mkdirSync(folder, { recursive: true })
    appendFileSync(file, entry("assistant", [prose("Reading notes")]))
    await side.untilEvent("the first note", said("Reading notes"))
    appendFileSync(file, `${entry("assistant", [prose("Second note")])}{"type":"progress"}\n{"half`)
    await side.untilEvent("the second note", said("Second note"))
    const cancelled = await side.ask(side.agents.cancel(side.session))
    return [cancelled, await answered]
  }
)

const titled = (title) => `${JSON.stringify({ type: "ai-title", aiTitle: title })}\n`

conversation(
  "takes over the titles Claude gives",
  { turns: { "": [init(), ...reply()] } },
  async (side) => {
    const { mkdirSync, writeFileSync: save } = await import("node:fs")
    const folder = `${side.home}/.claude/projects/${side.folder.replace(/[^a-zA-Z0-9]/g, "-")}`
    mkdirSync(folder, { recursive: true })
    const answers = []
    for (const title of ["First", "First", "Second", "[Your previous step was interrupted by x]"]) {
      save(`${folder}/${side.session}.jsonl`, titled(title))
      answers.push(await say(side, "Go"))
      await sleepAWhile()
    }
    return answers
  }
)

void play("Claude's tasks")
