import { describe, expect, it } from "vitest"

import type { DaytonaAccess } from "./daytona-access.js"
import { fakeDaytona, linuxRequest, spec, type FakeAccount } from "./daytona-test-support.js"
import { DAYTONA_DEFINITION, makeDaytonaProvider } from "./daytona.js"
import { readProfileOptions } from "./options.js"

describe("what a Daytona Linux sandbox starts from", () => {
  it.each<{
    readonly when: string
    readonly account: FakeAccount
    readonly values: Readonly<Record<string, unknown>>
    readonly source: unknown
    readonly notes?: ReadonlyArray<unknown>
  }>([
    {
      when: "at the profile's size",
      account: { snapshots: { team: { cpu: 8, memory: 16, disk: 20 } } },
      values: { snapshot: "team", cpu: 4 },
      source: { kind: "snapshot", snapshot: "team", resources: { cpu: 4, memory: 4, disk: 10 } }
    },
    {
      when: "at its old v0 size while the profile's sizes are untouched",
      account: { snapshots: { team: { cpu: 8, memory: 16, disk: 20 } } },
      values: { snapshot: "team" },
      source: { kind: "snapshot", snapshot: "team", resources: { cpu: 8, memory: 16, disk: 20 } },
      notes: [expect.stringContaining("8 CPU, 16 GB memory, 20 GB disk")]
    },
    {
      when: "at the default size when v0 doesn't know it",
      account: {},
      values: { snapshot: "team" },
      source: { kind: "snapshot", snapshot: "team", resources: { cpu: 2, memory: 4, disk: 10 } }
    },
    {
      when: "without a size on self-hosted Daytona, where the snapshot sets it",
      account: { access: "self-hosted" },
      values: { snapshot: "team", cpu: 4 },
      source: { kind: "v0-snapshot", snapshot: "team" }
    },
    {
      when: "as Daytona's v2 image when it was a built-in v0 snapshot",
      account: { access: "sandboxes" },
      values: { snapshot: "daytona-large" },
      source: { kind: "base", resources: { cpu: 4, memory: 8, disk: 10 } }
    }
  ])("starts a snapshot $when", async ({ account, values, source, notes }) => {
    const { client, calls } = fakeDaytona([], account)
    const provider = makeDaytonaProvider(client)
    const options = readProfileOptions(DAYTONA_DEFINITION, values)

    const created = await provider.create({ ...spec, linuxServerVersion: "0.1.120" }, options)

    expect(created).toMatchObject({ providerMachineId: "sb-1", platform: "linux" })
    expect(created.notes).toEqual(notes)
    expect(calls).toEqual([{ create: { ...linuxRequest, source } }])
  })

  it("starts from Daytona's own image and installs Codevisor's packages when the key can't build images", async () => {
    const { client, calls } = fakeDaytona([], { access: "sandboxes" })
    const provider = makeDaytonaProvider(client)
    const options = readProfileOptions(DAYTONA_DEFINITION, {})

    const created = await provider.create(spec, options)
    const beforeBoot = [...calls]
    await created.waitUntilReady?.()

    expect(await provider.availability?.(options)).toBeUndefined()
    expect(created.notes).toEqual([expect.stringContaining("can’t build images")])
    expect(beforeBoot).toEqual([
      {
        create: {
          ...linuxRequest,
          source: { kind: "base", resources: { cpu: 2, memory: 4, disk: 10 } }
        }
      }
    ])
    expect(calls.at(-1)).toMatchObject({
      run: "sb-1",
      command: expect.stringContaining("curl ca-certificates git sudo")
    })
  })

  it("fails setup when Daytona's own image can't install Codevisor's packages", async () => {
    const { client } = fakeDaytona([], { access: "sandboxes" })
    const provider = makeDaytonaProvider({
      ...client,
      run: () => Promise.resolve({ exitCode: 100, stdout: "", stderr: "no network\n" })
    })

    const created = await provider.create(spec, readProfileOptions(DAYTONA_DEFINITION, {}))

    await expect(created.waitUntilReady?.()).rejects.toThrow(
      "Installing curl, git and sudo failed: no network"
    )
  })

  it.each<{ readonly access: DaytonaAccess; readonly image?: string; readonly says: RegExp }>([
    { access: "none", says: /no access to Daytona v2.*Sandboxes and write Images/ },
    {
      access: "sandboxes",
      image: "ubuntu:24.04",
      says: /can’t build images.*Sandboxes and write Images/
    }
  ])("says what to change when the key's access is $access", async ({ access, image, says }) => {
    const { client, calls } = fakeDaytona([], { access })
    const provider = makeDaytonaProvider(client)
    const options = readProfileOptions(DAYTONA_DEFINITION, image ? { image } : {})

    expect(await provider.availability?.(options)).toMatch(says)
    await expect(provider.create(spec, options)).rejects.toThrow(says)
    expect(calls).toEqual([])
  })
})
