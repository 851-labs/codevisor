import { DAYTONA_DEFINITION } from "@codevisor/sandboxes/core"
import { afterEach, expect, it, vi } from "vitest"

import { fakeSandboxWorld } from "./sandbox-test-support.ts"

afterEach(() => vi.unstubAllGlobals())

it("checks the Windows release before buying a VM or minting a machine invite", async () => {
  const world = await fakeSandboxWorld()
  Object.assign(world.provider.definition, { profileFields: DAYTONA_DEFINITION.profileFields })
  const account = await world.deps.catalog.createAccount({
    provider: "daytona",
    label: "Test",
    values: { apiKey: "dtn_secret" }
  })
  const profile = await world.deps.catalog.createProfile({
    name: "Windows",
    provider: "daytona",
    accountId: account.id,
    values: { platform: "win32" }
  })
  const create = vi.spyOn(world.provider, "create")
  const invite = vi.spyOn(world.deps.account, "invite")
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue(Response.json({ targets: {} })))

  const sandbox = await world.manager.create({
    profileId: profile.id,
    projectId: "project-1",
    projectName: "Hello-World",
    repoUrl: "https://github.com/octocat/Hello-World.git"
  })
  await world.settled()

  expect(await world.deps.records.existing(sandbox.id)).toMatchObject({
    state: "failed",
    error: expect.stringContaining("Windows x64 server")
  })
  expect(create).not.toHaveBeenCalled()
  expect(invite).not.toHaveBeenCalled()
})
