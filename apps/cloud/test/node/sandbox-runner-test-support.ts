import type { FakeProviderOptions } from "@codevisor/sandboxes/core"
import { onTestFinished, vi } from "vitest"

import type { RunnerHarness } from "../../src/sandboxes/runner-setup.ts"
import { fakeSandboxWorld } from "./sandbox-test-support.ts"

export const alpha = "0.1.121-alpha.3140"
export const stable = "0.1.120"
export const base = (version: string) => "https://updates.codevisor.dev/updates/v" + version

interface RunnerProvider extends Pick<FakeProviderOptions, "id" | "platform" | "pauses"> {
  readonly images?: boolean
}

export const managedFeed = (version: string) =>
  Response.json({
    version,
    runnerArchiveBaseURL: base(version),
    runnerProtocol: 1,
    managedServer: true
  })

export const environment = async ({
  id: provider = "daytona",
  platform = "linux",
  pauses,
  images = true
}: RunnerProvider = {}) => {
  const world = await fakeSandboxWorld(pauses, { id: provider, platform })
  const { manager, deps } = world
  if (images) Object.assign(world.provider, { supportsLinuxImage: () => true })
  const feed = vi.fn(async (url: string) => {
    if (url === "https://updates.codevisor.dev/server/alpha.json") return managedFeed(alpha)
    if (url === "https://updates.codevisor.dev/server/stable.json")
      return Response.json({ version: stable })
    throw new Error("Unexpected manifest URL")
  })
  vi.stubGlobal("fetch", feed)
  onTestFinished(() => {
    vi.unstubAllGlobals()
  })
  const account = await deps.catalog.createAccount({
    provider,
    values: { apiKey: "dtn_secret" }
  })
  const profile = await deps.catalog.createProfile({
    name: "Test profile",
    provider,
    accountId: account.id,
    values: { size: "small" }
  })
  const request = {
    releaseChannel: "alpha" as const,
    profileId: profile.id,
    projectId: "project-1",
    defersWorkspace: true,
    harnessId: "codex",
    repoUrl: "https://github.com/octocat/Hello-World.git"
  }
  const signIn = async (
    id = "shared-test",
    createdAt = 1,
    credentialId = "test-credential-id",
    harnessId: RunnerHarness = "codex"
  ) => {
    await deps.environment.replaceGitSignIns([{ host: "github.com", token: "test-git-token" }])
    await deps.environment.merge("harness-shared-accounts", [
      {
        key: id,
        value: {
          harnessId,
          id,
          label: id,
          createdAt,
          credential: { id: credentialId, key: "a".repeat(43) }
        },
        timestamp: { wallMs: 1, counter: 0, deviceId: "mac" }
      }
    ])
  }
  return { world, manager, deps, request, signIn, feed }
}
