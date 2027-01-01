import { fixtureChanged } from "@codevisor/server/src/changes-test-support.js"
import { afterEach, beforeEach } from "vitest"

import { worksOnlyInsideNode } from "./inside-node.js"

const LOOK_EVERY_MS = 15
const every = setInterval
const stop = clearInterval

let waking: ReturnType<typeof setInterval> | undefined

beforeEach(({ task, skip }) => {
  skip(
    process.env["BLOOD_KIT_SKIPS"] === "1" && worksOnlyInsideNode(task),
    "Works only inside Node"
  )
  waking = every(fixtureChanged, LOOK_EVERY_MS)
})

afterEach(() => {
  stop(waking)
})
