import assert from "node:assert/strict"

import { choice } from "./machine-reader-fixture.mjs"
import { studio } from "./sandbox-fixture.mjs"

export function sidePlan(room, extra = {}) {
  const page = room.snapshot()
  const work = page.workspaces[0]
  assert.equal(work.side_project, "project")
  return {
    ...choice,
    project: work.side_project,
    run_location: "sideChat",
    workspace: work.id,
    ticket: page.launch,
    effort: "high",
    text: "Review the materials.",
    files: [],
    retry: false,
    ...extra
  }
}
export async function sandbox(t) {
  const f = await studio(t)
  const { relay, launch, page } = await f.open()
  const result = await launch()
  assert.equal(result.delivery, "accepted")
  const room = f.fleet.resolve(page.key)
  return {
    ...f,
    relay,
    room,
    id: result.workspace.home.id,
    nav: f.data.nav,
    original: room.routes.get(result.workspace.home.id)
  }
}
