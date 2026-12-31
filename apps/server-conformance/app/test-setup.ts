import { fixtureChanged } from "@codevisor/server/src/changes-test-support.js"
import { afterEach, beforeEach } from "vitest"

const LOOK_EVERY_MS = 15
const every = setInterval
const stop = clearInterval

let waking: ReturnType<typeof setInterval> | undefined

beforeEach(() => {
  waking = every(fixtureChanged, LOOK_EVERY_MS)
})

afterEach(() => {
  stop(waking)
})
