---
name: codevisor-bots
description: Use when the user asks you to list, create, rename, change, fork, archive, restore, or delete a Codevisor bot, to view or customize its mascot, or to add or remove a project on one, and when you need to message a bot. A bot is the user's long-lived assistant in Bots mode, not an agent you start for a task.
---

# Codevisor bots

A **bot** is a Codevisor chat with its own folder and read-only checkouts of one or more projects. It shows in the sidebar's Bots mode.

| To                                    | Call                                                                                    |
| ------------------------------------- | --------------------------------------------------------------------------------------- |
| List bots, archived ones included     | `bots.list()`                                                                           |
| Read one                              | `bots.get({ botId })`                                                                   |
| Create one                            | `bots.create({ name, harnessId, projectIds, configSelections?, mascot? })`              |
| Rename it, or change mascot or model  | `bots.update({ botId, name?, mascot?, configSelections? })`                             |
| Fork it onto another harness or model | `bots.fork({ botId, harnessId, configSelections?, name?, mascot?, moveAgents? })`       |
| Archive or restore it                 | `bots.update({ botId, isArchived: true })` or `isArchived: false`                       |
| Add or remove a project               | `bots.projects_add({ botId, projectId })`, `bots.projects_remove({ botId, projectId })` |
| Delete it                             | `bots.delete({ botId, confirm: true })`                                                 |
| Message it                            | `bots.message({ botId, text, machine? })`                                               |
| Read your thread with it              | `bots.messages({ botId, machine?, limit?, before? })`                                   |

```js
;async () => {
  const { items } = await projects.list()
  const project = items.find((p) => p.name === "web")
  return bots.create({
    name: "Release Notes",
    harnessId: "codex",
    projectIds: [project.projectId],
    configSelections: { model: "gpt-6" }
  })
}
```

- A bot runs on one machine. Create it there with that machine's `projectIds`: `bots.create({ …, machine: "studio" })`, after `projects.list({ machine: "studio" })`.
- `harnessId` is an id from `harnesses.list()` and can't change later.
- `configSelections` sets the bot chat's options, such as `{ model }`. `server.capabilities({ harnessId })` lists each option's `id` and values. Leave it out for the harness defaults. `bots.get` and `bots.list` return the bot's current `configSelections`.
- `bots.fork` makes a new bot with the old bot's mascot, notes and conversation. It creates fresh project checkouts and copies the bot's own files and folders, including reports and scripts. It skips symbolic links. On the same machine, the fork also gets independent copies of event subscriptions and reminders, so both bots receive future events. The old bot's agents move to the fork unless you pass `moveAgents: false`.

## Viewing and editing a mascot

- `bots.get({ botId })` returns the saved `mascot`. To see it, call `bots.mascot_preview({ botId })`. The PNG appears in the tool result. Use `framing: "figure"` for the full body.
- `bots.mascot_options()` lists body colors, hats, eyewear, each item's swatches, and `nextBotMascot`. Use the IDs from these lists.
- To try changes without saving, pass `mascot` to `bots.mascot_preview`. Omit `botId` to start from the next new bot's default color with no accessories.
- Pass the same `mascot` to `bots.create`, `bots.fork` or `bots.update` to save it. Only include fields you want to change. A fork starts with the source bot's look.
- Set `color` for the body. Use `hat: "none"` or `eyewear: "none"` to remove an item. Changing an item resets its color to `"auto"` unless you choose a swatch with `hatColor` or `eyewearColor`.

For example, try a red beanie while keeping everything else.

```js
;async () => {
  const { items } = await bots.list()
  const bot = items.find((item) => item.name === "Release Notes")
  return bots.mascot_preview({ botId: bot.botId, mascot: { hat: "beanie", hatColor: "red" } })
}
```

## Messaging a bot

`bots.message({ botId, text })` writes to a bot from you, whether you are another bot or an agent. You and that bot share one thread, which the user is not part of. The bot's reply reaches you as a `<codevisor-event type="thread.message" threadId="…">`, and `bots.messages({ botId })` reads the thread back.

- It works across machines. For a bot on another machine pass `machine`, the same as for the other `bots` tools: `bots.message({ botId, text, machine })`. A reply's event carries the bot's `machineId`, which you can pass as `machine`.
- `agents.message` refuses a bot. A bot is not an agent.
- A bot refuses `bots.message` from an agent it started. It already gets that agent's final reply when the turn ends, so put what it needs there.
- Write when you have something the bot needs or a question for it. Don't write only to acknowledge.

A bot is always the user's. No agent owns one, so the agent tools don't act on bots: archiving, detaching, cancelling, answering its questions, renaming, and changing its mode, goal, model or queue through `agents` are all refused. Use `bots.update` and `bots.delete`, and only when the user asks.
