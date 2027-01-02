import { constants, copyFileSync, existsSync } from "node:fs"
import { join } from "node:path"

import { askAll, readingQuestions } from "./asking.mjs"
import { changes, made, mistakes } from "./changes.mjs"
import { makeChanges, named } from "./changing.mjs"
import { differencesIn } from "./differences.mjs"
import { knownIds } from "./known-ids.mjs"
import { comparesOnlyKinds, kindsOf, rulesFor } from "./left-out.mjs"
import { pathOf } from "./questions.mjs"
import { whileServing } from "./servers.mjs"
import { putCodexIn } from "./stand-in-codex.mjs"
import { chatEvents, differingRows, untilErased } from "./stored.mjs"
import { makeTwins } from "./twins.mjs"

export const compareChanges = async (comparison) => {
  const { home, writing, differences, say } = comparison
  const steps = changes(knownIds(home.database, 20), home.home)
  const wrong = mistakes(writing)
  const one = await changedBy("typescript", steps, wrong, comparison)
  const other = await changedBy("blood", steps, wrong, comparison)
  const rules = rulesFor(makeTwins())

  for (const [at, { method, path, body }] of steps.entries()) {
    const found = differencesIn(one.seen[at], other.seen[at], rules.events)
    differences.add(`${method} ${patternOf(path)}`, `step ${at + 1} ${shortened(body)}`, found)
  }
  for (const [at, { method, route }] of wrong.entries()) {
    const found = differencesIn(
      one.refusals[at],
      other.refusals[at],
      rules.mistakes(`${method} ${route}`)
    )
    differences.add(`${method} ${route}`, "a wrong body", found)
  }
  differences.add(
    "wrong bodies",
    "what apps hear",
    differencesIn({ events: one.afterRefusals }, { events: other.afterRefusals }, rules.events)
  )
  for (const [at, { route, values, answer }] of one.after.entries()) {
    const answers = [answer, other.after[at]?.answer]
    const pair = comparesOnlyKinds(route) ? answers.map(kindsOf) : answers
    const found = differencesIn(...pair, rules.changes(route))
    differences.add(`${route} after the changes`, pathOf(route, values), found)
  }
  for (const { table, key, rows } of differingRows(one, other, rules.events.twins)) {
    differences.add(`table ${table}`, key, differencesIn(...rows, rules.rows(table)))
  }
  const [events, otherEvents] = [one, other].map((side) => chatEvents(side, chatsIn(side.names)))
  for (const [at, chat] of events.entries()) {
    differences.add(
      "events of a chat",
      `chat ${at + 1}`,
      differencesIn(chat, otherEvents[at], rules.changes(""))
    )
  }
  say("Both servers made the same changes")
  return `Changes: ${steps.length} and ${wrong.length} wrong ones, then ${one.after.length} answers`
}

const changedBy = async (server, steps, wrong, { home, answers, reading, say }) => {
  home.renew()
  putCodexIn(home.home)
  const after = []
  const result = await whileServing(server, home.home, answers, async () => {
    say(`The ${server} server makes ${steps.length} changes`)
    const all = await makeChanges(steps, wrong)
    say("It answers about what has changed")
    const questions = readingQuestions(reading, touched(all.names))
    await askAll(questions, (question, answer) => after.push({ ...question, answer }), {
      follows: false
    })
    await untilErased(home.changedDatabase)
    return all
  })
  const { names, ...seen } = result
  const database = join(answers, `${server}.sqlite`)
  for (const end of ["", "-wal"]) {
    const from = `${home.changedDatabase}${end}`
    if (existsSync(from)) copyFileSync(from, `${database}${end}`, constants.COPYFILE_FICLONE)
  }
  return {
    database,
    names,
    ...named(names, seen),
    after: inOrder(after.map((one) => named(names, one)))
  }
}

const chatsIn = (names) => [made.chat, made.second, names.get("nameless"), names.get("forked")]

const touched = (names) => ({
  chats: chatsIn(names),
  items: [],
  entries: [],
  projects: [made.project, names.get("scratch")],
  workspaces: [made.workspace, made.emptied],
  bots: [made.bot, names.get("twin")],
  files: [],
  mcps: [],
  folders: [],
  namespaces: []
})

const inOrder = (after) => after.toSorted((a, b) => addressOf(a).localeCompare(addressOf(b)))
const addressOf = ({ route, values }) => `${route} ${JSON.stringify(values)}`
const patternOf = (path) =>
  path.replaceAll(/[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}|\$\w+/gi, ":id")
const shortened = (body) => (body === undefined ? "" : JSON.stringify(body).slice(0, 120))
