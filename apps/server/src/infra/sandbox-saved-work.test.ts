import type { ExecRequest, ExecResult } from "@codevisor/sandboxes"
import { describe, expect, it } from "vitest"

import { run } from "../server-context.js"
import {
  ok,
  PUSHED_BRANCH,
  readsBranch,
  restoresWork,
  sandboxHarness,
  SAVED_WORK,
  type SandboxHarnessOptions
} from "./sandbox-test-support.js"

const request = { profileId: "profile-1", projectId: "project-1", name: "Spike box" }

const refused = (error: string): ExecResult => ({
  exitCode: 22,
  stdout: JSON.stringify({ error }),
  stderr: "curl: (22) The requested URL returned error"
})

const archived = async (options: SandboxHarnessOptions = {}) => {
  const harness = await sandboxHarness(options)
  await harness.machines.create(request)
  await harness.machines.settled()
  const workspace = harness.workspaces[0]
  if (workspace === undefined) throw new Error("No workspace was placed")
  workspace.isArchived = true
  await harness.machines.watch()
  return harness
}

type Harness = Awaited<ReturnType<typeof archived>>

const archivedPlaceholder = async (harness: Harness) =>
  (await run(harness.services.db.listWorkspaces)).find((workspace) => workspace.id === "id-2")

const restored = async (harness: Harness) => {
  await harness.machines.restore("id-2")
  await harness.machines.settled()
  const [machine] = await harness.machines.list()
  if (machine === undefined) throw new Error("No sandbox was restored")
  const lines = (await harness.machines.log(machine.id)).map((log) => log.line)
  return { machine, lines }
}

const lastClone = (harness: Harness) =>
  harness.toolCalls.findLast((call) => call.tool === "codevisor.projects.clone")?.args

const workPutBack = (harness: Harness): ReadonlyArray<unknown> =>
  harness.curls.filter(restoresWork).map((curl) => JSON.parse(curl.stdin ?? "") as unknown)

describe("a sandbox's project across archive and restore", () => {
  it("comes back on the branch it pushed, with none of its files kept", async () => {
    const harness = await archived()
    const archive = await harness.machines.list()
    const kept = await harness.deps.savedWork.get("id-2")

    const { machine, lines } = await restored(harness)

    expect(archive).toMatchObject([{ state: "archived", hasSavedWork: true }])
    expect(kept).toEqual(PUSHED_BRANCH)
    expect(machine).toMatchObject({ state: "ready", workspaceId: "id-2" })
    expect(workPutBack(harness)).toEqual([PUSHED_BRANCH])
    expect(lines).toContain("Checked out codevisor/pear")
    expect(await harness.deps.savedWork.get("id-2")).toBeUndefined()
  })

  it.each([
    { why: "it pushed no branch", answer: ok() },
    { why: "its branch couldn't be read", answer: refused("Route not found") }
  ])("starts on a new branch and says so when $why", async ({ answer }) => {
    const harness = await archived({ onCurl: (curl) => (readsBranch(curl) ? answer : ok()) })
    const archive = await harness.machines.list()

    const { machine, lines } = await restored(harness)

    expect(archive[0]?.state).toBe("archived")
    expect(archive[0]?.hasSavedWork).toBeUndefined()
    expect(machine.state).toBe("ready")
    expect(lastClone(harness)).toMatchObject({ startsOnNewBranch: true })
    expect(workPutBack(harness)).toEqual([])
    expect(lines).toContain(
      "It starts on a new branch. Codevisor keeps a sandbox's chats, not its project files."
    )
  })

  it("starts on a new branch when the remote no longer has the old one", async () => {
    const harness = await archived({
      onCurl: (curl) => {
        if (readsBranch(curl)) return ok(JSON.stringify(PUSHED_BRANCH))
        return ok(JSON.stringify(restoresWork(curl) ? { restored: false } : {}))
      }
    })

    const { machine, lines } = await restored(harness)

    expect(machine.state).toBe("ready")
    expect(lines).toContain(
      "codevisor/pear is no longer on the remote, so it starts on a new branch"
    )
  })

  it("still puts back the work an older Codevisor saved", async () => {
    const harness = await archived()
    await harness.deps.savedWork.put("id-2", SAVED_WORK)

    const { lines } = await restored(harness)

    expect(workPutBack(harness)).toEqual([SAVED_WORK])
    expect(lines).toContain("Brought back codevisor/pear with its unpushed work")
  })

  it("archives the sandbox again instead of starting empty when the saved work isn't on this Mac", async () => {
    const harness = await archived()
    await harness.deps.savedWork.remove("id-2")

    const { machine } = await restored(harness)

    expect(machine).toMatchObject({ state: "archived", workspaceId: "id-2", hasSavedWork: true })
    expect(harness.logs).toContain(
      `Restoring sandbox Spike box (${machine.id}) failed, so it is archived again: The work Spike box had before it was archived isn't on this Mac. Restore it from the Mac that archived it.`
    )
    expect(await archivedPlaceholder(harness)).toMatchObject({ isArchived: true })
    expect(harness.provider.machines.size).toBe(0)
    expect(workPutBack(harness)).toEqual([])
  })

  it("archives the sandbox again with its saved work when the sandbox refuses it, so restoring again puts it back", async () => {
    let refusals = 1
    const onCurl = (curl: ExecRequest): ExecResult => {
      if (readsBranch(curl)) return ok(JSON.stringify(PUSHED_BRANCH))
      if (!restoresWork(curl) || refusals === 0) return ok()
      refusals -= 1
      return refused("Repository lacks these prerequisite commits")
    }
    const harness = await archived({ onCurl })

    const { machine: again } = await restored(harness)
    const keptAfterFailure = await harness.deps.savedWork.get("id-2")
    const { machine } = await restored(harness)

    expect(again).toMatchObject({ state: "archived", hasSavedWork: true })
    expect(harness.logs).toContain(
      `Restoring sandbox Spike box (${again.id}) failed, so it is archived again: PUT /v1/projects/remote-project/saved-work failed on the sandbox: curl: (22) The requested URL returned error: Repository lacks these prerequisite commits`
    )
    expect(keptAfterFailure).toEqual(PUSHED_BRANCH)
    expect(machine).toMatchObject({ state: "ready", workspaceId: "id-2" })
    expect(workPutBack(harness)).toEqual([PUSHED_BRANCH, PUSHED_BRANCH])
    expect(await harness.deps.savedWork.get("id-2")).toBeUndefined()
  })
})
