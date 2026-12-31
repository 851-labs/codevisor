import { base, ended, event, given, says, stepEnded, turn } from "./opencode-scripts.mjs"
import { scenariosFor } from "./scenarios.mjs"

const { say, conversation, play } = scenariosFor("opencode", base, "ses_1")

const started = (id, name, more) => event("session.tool.input.started", { id, name }, more)
const called = (id, input, more) => event("session.tool.called", { id, input }, more)
const progressed = (id, metadata, more) => event("session.tool.progress", { id, metadata }, more)
const succeeded = (id, content, metadata, more) =>
  event("session.tool.success", { id, content, metadata }, more)
const failed = (id, error, more = {}, place) =>
  event("session.tool.failed", { id, error, ...more }, place)
const words = (text) => [{ type: "text", text }]
const tool = (id, name, input, content = words("done"), metadata = {}) => [
  started(id, name),
  called(id, input),
  succeeded(id, content, metadata)
]

const tools = {
  "a command": [
    started("t1", "shell"),
    called("t1", { command: "ls", description: "List" }),
    progressed("t1", { output: "a" }),
    progressed("t1", undefined),
    succeeded("t1", words("a\nb"), { exit: 0 }),
    ...tool("t2", "bash", { cmd: "pwd", workdir: "sub" }),
    ...tool("t3", "Shell", { cwd: "/tmp" })
  ],
  "file work": [
    ...tool("t1", "read", { path: "notes.txt" }, words('{"type":"text-page","content":"one"}')),
    ...tool("t2", "read", { filePath: "/etc/hosts" }, words('{"encoding":"utf8","content":"x"}')),
    ...tool("t3", "read", { path: "sub" }, words('{"entries":["a",{"path":"b"},3]}')),
    ...tool("t4", "read", { path: "" }, words("{broken")),
    ...tool("t5", "read", {}, words('{"other":1}')),
    ...tool("t6", "edit", { path: "notes.txt" }),
    ...tool("t7", "write", { filePath: "../up.txt" }),
    ...tool("t8", "apply_patch", {
      patchText:
        "*** Begin Patch\n*** Update File: a.txt\n*** Move to: b.txt\n*** Add File: /c.txt\n*** Delete File: a.txt\n*** End Patch"
    })
  ],
  "searches and others": [
    ...tool("t1", "grep", { path: "src", pattern: "x" }),
    ...tool("t2", "glob", { pattern: "*" }),
    ...tool("t3", "webfetch", { url: "https://example.com" }),
    ...tool("t4", "external_directory", { filepath: "/other" }),
    ...tool("t5", "mystery", { a: 1 }),
    ...tool("t6", "context7_resolve_library_id", { path: 3 })
  ],
  pictures: tool("t1", "read", { path: "a.png" }, [
    { type: "text", text: "An image" },
    { type: "file", uri: "data:image/png;base64,aGk=" },
    { type: "file", uri: "data:image/png;name=a;base64,aGk=" },
    { type: "file", uri: "data:text/plain;base64,aGk=" },
    { type: "file", uri: "file:///a.png" },
    { type: "text" },
    "odd"
  ]),
  "failed tools": [
    started("t1", "shell"),
    called("t1", { command: "false" }),
    progressed("t1", { output: "oops" }),
    failed("t1", { type: "exit", message: "It broke" }),
    started("t2", "read"),
    failed("t2", undefined, { content: words("partly"), metadata: { a: 1 } }),
    failed("t3", { type: "gone" }),
    succeeded("t4", undefined, undefined),
    called("t5", undefined),
    progressed("t6", { a: 1 }),
    event("session.tool.called", { input: {} })
  ],
  "a skill": [
    started("t1", "skill"),
    called("t1", { name: "tidy" }),
    succeeded("t1", words("Loaded"), { name: "tidy" })
  ]
}

for (const [name, moves] of Object.entries(tools)) {
  conversation(`reports ${name}`, { turns: { "": turn(...moves) } }, (side) => say(side, "go"))
}

const patch = (before, after, head = "@@ -1,3 +1,3 @@", ending = "") =>
  `--- a/notes.txt\n+++ b/notes.txt\n${head}\n one\n-${before}\n+${after}\n three\n${ending}`
const changed = (file, contents, status = "modified") => ({ file, patch: contents, status })
const cut = "\\ No newline at end of file"

const files = {
  "project/notes.txt": "one\ntwo!\nthree\n",
  "project/new.txt": "fresh\n",
  "project/bare.txt": "one\nlast",
  "project/ended.txt": "one\nlast\n",
  "project/long.txt": Array.from({ length: 30 }, (_, at) => `line ${at + 1}\n`).join("")
}
const edits = {
  "an edit": [changed("notes.txt", patch("two", "two!"))],
  "an edit that moved": [changed("notes.txt", patch("two", "two!", "@@ -11,3 +11,3 @@"))],
  "an edit it can't undo": [changed("notes.txt", patch("two", "other"))],
  "new, deleted and missing files": [
    changed("new.txt", "@@ -0,0 +1 @@\n+fresh\n", "added"),
    changed(
      "$here/old.txt",
      "--- a/old.txt\n+++ /dev/null\n@@ -1,2 +0,0 @@\n-one\n-two\n",
      "deleted"
    ),
    changed("missing.txt", patch("two", "two!")),
    changed("notes.txt", ""),
    { file: "notes.txt" }
  ],
  "a lost last line break": [
    changed("bare.txt", `@@ -1,2 +1,2 @@\n one\n-first\n+last\n${cut}\n`),
    changed("bare.txt", `@@ -1,2 +1,2 @@\n one\n-first\n${cut}\n+last\n${cut}\n`),
    changed("ended.txt", `@@ -1,2 +1,2 @@\n one\n-first\n${cut}\n+last\n`),
    changed("ended.txt", `@@ -1,2 +1,2 @@\n one\n-first\n+last\n${cut}\n`)
  ],
  "two places at once": [
    changed(
      "long.txt",
      "@@ -2,3 +2,2 @@\n line 2\n-gone\n line 3\n@@ -20,3 +19,3 @@\n line 19\n-was 20\n+line 20\n line 21\n"
    ),
    changed(
      "long.txt",
      "@@ -2,2 +2,3 @@\n line 2\n+line 3\n line 4\n@@ -19 +20 @@\n-old\n+line 20\n"
    ),
    changed("long.txt", "@@ -2,9 +2,3 @@\n line 2\n+line 3\n line 4\n")
  ]
}

for (const [name, entries] of Object.entries(edits)) {
  conversation(
    `shows ${name}`,
    {
      files,
      turns: {
        "": turn(...tool("t1", "edit", { path: "notes.txt" }, words("ok"), { files: entries }))
      }
    },
    (side) => say(side, "go")
  )
}

const child = { session: "ses_child" }
const grandchild = { session: "ses_grandchild" }
const born = (parentID, title, place) => event("session.created", { parentID, title }, place)

conversation(
  "follows sub-agents",
  {
    files,
    turns: {
      "": turn(
        started("a1", "subagent"),
        called("a1", { description: "Look around", prompt: "Look", agent: "general" }),
        born("ses_1", "Look around", child),
        born("ses_unknown", "Nobody", { session: "ses_stray" }),
        event("session.execution.started", {}, child),
        says("Looking", "msg_c", child),
        event("session.reasoning.delta", { assistantMessageID: "msg_c", delta: "Hmm" }, child),
        started("t1", "edit", child),
        called("t1", { path: "notes.txt" }, child),
        succeeded(
          "t1",
          words("ok"),
          { files: [changed("notes.txt", patch("two", "two!"))] },
          child
        ),
        started("a2", "subagent", child),
        called("a2", { description: "Dig" }, child),
        born("ses_child", undefined, grandchild),
        says("Digging", "msg_g", grandchild),
        started("t2", "shell", grandchild),
        failed("t2", { type: "exit", message: "No" }, {}, grandchild),
        ended("failed", {}, grandchild),
        ended("interrupted", {}, grandchild),
        ended("succeeded", {}, child),
        stepEnded({}),
        succeeded("a1", words("Found it"), { sessionID: "ses_child", status: "completed" }),
        started("a3", "subagent"),
        called("a3", { description: "More", sessionID: "ses_child" }),
        succeeded("a3", words("Going"), { sessionID: "ses_child", status: "running" }),
        says("After", "msg_c", child),
        says("stray", "msg_s", { session: "ses_stray" })
      )
    }
  },
  (side) => say(side, "go")
)

const usage = (tokens) => [given, stepEnded({ tokens }), ended()]
const costs = {
  "adds up nothing": usage(undefined),
  "adds up odd numbers": usage({ input: "many", output: 7 }),
  "keeps the last step": [
    given,
    stepEnded(),
    event("session.step.failed", { tokens: { input: 3 }, error: "odd" }),
    ended()
  ]
}

for (const [name, moves] of Object.entries(costs)) {
  conversation(`${name} when it reports usage`, { turns: { "": moves } }, (side) => say(side, "go"))
}

conversation(
  "reports no usage for a model of unknown size",
  { session: { model: { providerID: "anthropic", id: "haiku" } } },
  (side) => say(side, "go")
)

void play("OpenCode at work")
