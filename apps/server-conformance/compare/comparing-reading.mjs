import { readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"

import { askAll, readingQuestions } from "./asking.mjs"
import { differencesIn } from "./differences.mjs"
import { followEvents } from "./events.mjs"
import { knownIds } from "./known-ids.mjs"
import { comparesOnlyKinds, kindsOf, rulesFor } from "./left-out.mjs"
import { pathOf, whyNotAsked } from "./questions.mjs"
import { whileServing } from "./servers.mjs"
import { makeTwins } from "./twins.mjs"

export const compareReading = async ({ home, answers, many, reading, differences, say }) => {
  const questions = readingQuestions(reading, knownIds(home.database, many))
  const fileFor = (at) => join(answers, "typescript", `${at}.json`)
  const rules = rulesFor(makeTwins())
  const asked = []
  const keep = ({ route, values }, answer) => {
    writeFileSync(fileFor(asked.length), JSON.stringify(answer))
    asked.push({ route, values, at: asked.length })
  }
  const compare = ({ route, values, at }, answer) => {
    const expected = JSON.parse(readFileSync(fileFor(at), "utf8"))
    differences.add(
      route,
      pathOf(route, values),
      differencesInAnswers(rules, route, expected, answer)
    )
  }

  home.renew()
  await whileServing("typescript", home.home, answers, async () => {
    await untilStarted()
    say(`The TypeScript server answers ${questions.length} questions and their next pages`)
    await askAll(questions, keep, { follows: true })
  })
  home.renew()
  await whileServing("blood", home.home, answers, async () => {
    await untilStarted()
    say(`The Blood server answers the same ${asked.length}`)
    await askAll(asked, compare, { follows: false })
  })

  const routes = new Set(asked.map(({ route }) => route))
  const skipped = reading.filter((route) => whyNotAsked(route) !== undefined)
  return [
    `Reading: ${asked.length} answers of ${routes.size} routes. Not asked:`,
    ...skipped.map((route) => `    ${route}: ${whyNotAsked(route)}`)
  ].join("\n")
}

const untilStarted = async () => {
  const events = await followEvents()
  await events.untilStarted()
  await events.close()
}

const differencesInAnswers = (rules, route, expected, answer) => {
  const pair = comparesOnlyKinds(route) ? [expected, answer].map(kindsOf) : [expected, answer]
  return differencesIn(...pair, rules.reading(route))
}
