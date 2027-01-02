import assert from "node:assert/strict"
import { readFile } from "node:fs/promises"
import { test } from "node:test"

import { botsOn, conversation } from "./bots.mjs"
import { paneAnswer, sampleDiff, simulatorList, terminalReplay } from "./panes.mjs"
import { chatsOn, navigation } from "./records.mjs"
import { tours } from "./scenes.mjs"
import { githubAnswer, newSandbox, sandboxLog } from "./setup.mjs"
import { transcriptOf } from "./transcripts.mjs"
import { machines } from "./world.mjs"

const sample = (name) =>
  readFile(new URL("../../apps/client/samples/" + name + ".blood", import.meta.url), "utf8")

test("the finished chat draft ends immediately after line 20", async () => {
  const steps = tours["chat-draft"].shots["chat-draft"]
  const loaded = tours.chats.shots["chat-done"]
  assert.deepEqual(steps.slice(0, loaded.length), loaded)
  const value = steps.find(([, command]) => command.startsWith("draft "))[1].slice(6)
  const client = JSON.parse(
    await readFile(new URL("../../apps/client/reference.json", import.meta.url), "utf8")
  )
  const inputs = client["chat-draft"].slice(2, -1)
  assert.equal(
    inputs.map((input) => (input === "key shift+enter" ? "\n" : input.slice(5))).join(""),
    value
  )
  assert.equal(value.length, 279)
  assert.deepEqual(
    value.split("\n"),
    Array.from({ length: 20 }, (_, i) => "Draft line " + String(i + 1).padStart(2, "0"))
  )
})

test("the bot tour alone adds the client cast with corresponding sessions and panes", async () => {
  const source = await sample("bots")
  const names = []
  for (const machine of machines) {
    assert.deepEqual(botsOn(machine), [])
    const host = { ...machine, bots: true }
    const { sessions, panes, workspaces } = navigation(host)
    for (const { record } of botsOn(host)) {
      names.push(record.name)
      const { color, hat, eyewear } = record.mascot
      assert.ok(
        source.includes(
          "bot(" + [record.name, color, hat, eyewear].map((s) => JSON.stringify(s)).join(", ") + ")"
        )
      )
      assert.ok(sessions.some((s) => s.id === record.sessionId))
      assert.ok(workspaces.some((w) => w.id === record.workspaceId))
      assert.ok(panes.some((p) => p.resourceId === record.sessionId))
      const chat = chatsOn(host).find((c) => c.id === record.sessionId)
      for (const { text } of conversation(chat).messages) assert.ok(source.includes(text))
    }
  }
  assert.equal(new Set(names).size, 7)
})

test("sandbox startup and worktree failures stay in their own tours", async () => {
  const source = await sample("sandbox/provider")
  for (const line of sandboxLog) assert.ok(source.includes(line))
  const request = { id: "orchard-1", profileId: "small" }
  assert.equal(newSandbox(request, "prepared").state, "ready")
  assert.equal(newSandbox(request, "progress").steps.at(-1).endedAt, undefined)
  assert.match(newSandbox(request, "failed").error, /clone/)
  for (const worktree of ["running", "failed"]) {
    const chat = chatsOn({ ...machines[0], worktree })[0]
    const page = transcriptOf(chat, 1)
    assert.equal(page.setupActivities[0].state, worktree)
    assert.equal(page.items.length, 1)
  }
  assert.deepEqual(transcriptOf(chatsOn(machines[0])[0], 1).setupActivities, [])
})

test("pane fixtures use client text, diffs, terminal and simulator names", async () => {
  const document = paneAnswer(new URL("http://localhost/v1/fs/document?path=/sample/src/picker.ts"))
  assert.ok((await sample("editor")).includes(JSON.stringify(document.content)))
  assert.equal(paneAnswer(new URL("http://localhost/v1/fs/file?path=/not-a-sample")), undefined)
  const diff = sampleDiff("/sample", "branch")
  assert.match(diff.files[0].newText, /id\.trim/)
  assert.deepEqual(sampleDiff("/sample", "staged").files, [])
  const source = await sample("simulators/host")
  for (const device of simulatorList.devices) assert.ok(source.includes(device.name))
  const terminal = await sample("terminals")
  for (const line of ["search by name", "match emoji variants", "2 passed"]) {
    assert.ok(terminal.includes(line))
    assert.ok(terminalReplay.data.includes(line))
  }
})

test("Device Settings matches the sample phone and requires a known device", () => {
  const base = "http://localhost/v1/simulators/settings?udid="
  const settings = (id) => paneAnswer(new URL(base + id))
  assert.equal(settings("missing"), undefined)
  assert.equal(settings("one").liquidGlass, 0.35)
  assert.equal(settings("one").reduceMotion, false)
  assert.equal(settings("one").audioOutputs[0].name, "Speakers")
})

test("the fork and child are confined to the family picture", () => {
  const machine = machines.find(({ deviceId }) => deviceId === "this-mac")
  const sessions = navigation({ ...machine, family: true }).sessions
  const chart = sessions.find(({ title }) => title === "Chart token spend per model")
  const child = sessions.find(({ title }) => title === "Compare token prices")
  assert.equal(child.createdByAgentId, chart.id)
  assert.equal(
    chart.forkedFromAgentId,
    sessions.find(({ title }) => title === "Cache prompt prefixes between runs").id
  )
  assert.equal(child.sidebarState, "idle")
  const activity = navigation({ ...machine, inspection: true }).sessions
  assert.ok(!activity.some((chat) => chat.forkedFromAgentId || chat.createdByAgentId))
})

const finishedChat = (machine) => {
  const chat = chatsOn(machine).find(({ title }) => title === "Add skin tones to the picker")
  return transcriptOf(chat, 0, new URLSearchParams()).items
}

test("the board is only in its own picture, in the same words as in the client", async () => {
  const thisMac = machines.find(({ deviceId }) => deviceId === "this-mac")
  const answers = await readFile(
    new URL("../../apps/client/samples/transcript/answers.blood", import.meta.url),
    "utf8"
  )
  assert.ok(!finishedChat(thisMac).some(({ apps }) => apps))
  const [asked, answered] = finishedChat({
    ...thisMac,
    ...tours["chat-app"].machines["this-mac"]
  }).slice(-2)
  assert.equal(asked.text, "Show the board")
  assert.ok(answers.includes(`"${answered.text}"`))
  for (const word of [answered.apps[0].serverName, answered.apps[0].resourceUri])
    assert.ok(answers.includes(`"${word}"`))
})

test("empty and paged recovery sessions keep the same existing chat", () => {
  const local = machines.find(({ deviceId }) => deviceId === "this-mac")
  const page = (recovery) => {
    const machine = { ...local, recovery }
    const chat = chatsOn(machine).find(({ title }) => title === "Add skin tones to the picker")
    return transcriptOf(chat, 1)
  }
  assert.deepEqual(page("empty").items, [])
  assert.ok(page("older").items.length > 0)
  assert.equal(page("older").nextBefore, "previous")
  assert.equal(page("older").hasMore, true)
  assert.equal(page("offline").hasMore, false)
})

test("the demo GitHub login stays on the code screen", () => {
  assert.equal(githubAnswer("/v1/projects/clone-access").code, "auth_failed")
  const login = githubAnswer("/v1/git/auth/login")
  assert.equal(login.state, "waiting")
  assert.equal(new URL(login.verificationUrl).hostname, "example.org")
  assert.deepEqual(githubAnswer("/v1/git/auth/login/" + login.id), login)
})

test("disconnect the mock stream only after the transcript has loaded", () => {
  const steps = tours["chat-reconnecting"].shots["chat-reconnecting"]
  const loaded = steps.findIndex(
    ([action, label]) => action === "await" && label.includes("variants")
  )
  assert.ok(loaded >= 0)
  assert.deepEqual(steps[loaded + 1], ["interrupt", "this-mac"])
})

test("bot previews match the cast and only the split adds a document", async () => {
  const source = await sample("bots")
  const machine = { ...machines.find(({ deviceId }) => deviceId === "this-mac"), bots: true }
  const { sessions, panes } = navigation(machine)
  for (const name of ["Scout", "Bramble"]) {
    const chat = sessions.find(({ title }) => title === name)
    assert.ok(source.includes(chat.latestBotMessage.text))
  }
  const pixel = sessions.find(({ title }) => title === "Pixel")
  const tabs = (list) => list.filter((tab) => tab.workspaceId === pixel.workspaceId)
  assert.equal(tabs(panes).length, 1)
  const split = tabs(navigation({ ...machine, botSplit: true }).panes)
  assert.deepEqual(
    split.map(({ title }) => title),
    ["Pixel", "README.md"]
  )
})
