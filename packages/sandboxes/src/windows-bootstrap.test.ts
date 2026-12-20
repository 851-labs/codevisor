import { afterEach, describe, expect, it, vi } from "vitest"

import { bootstrapMachine, startServerRequest, windowsArchive } from "./bootstrap.js"
import { makeFakeSandboxProvider } from "./fake-provider.js"
import { INSTABOX_DEFINITION } from "./instabox.js"
import { sandboxRemote } from "./remote.js"

const stable = "https://updates.codevisor.dev/server/stable.json"
const name = "codevisor-server-windows-x64.tar.gz"
const url = "https://updates.codevisor.dev/updates/build-123/" + name
const sha256 = "ac".repeat(32)
const machine = { providerMachineId: "win-1", platform: "win32" } as const
const inviteCode = "cvi1.test.private-token"

afterEach(() => vi.unstubAllGlobals())

describe("Windows sandbox installation", () => {
  it("resolves a single stable Windows build and pins its SHA-256 before installing", async () => {
    const fetcher = vi
      .fn()
      .mockResolvedValueOnce(Response.json({ targets: { "windows-x64": { archiveURL: url } } }))
      .mockResolvedValueOnce(new Response(sha256 + "  " + name + "\n"))
    vi.stubGlobal("fetch", fetcher)
    expect(await windowsArchive()).toEqual({ url, sha256 })
    expect(fetcher.mock.calls.map(([input]) => input)).toEqual([stable, url + ".sha256"])
  })

  it.each([
    [{}, "doesn't include a Windows"],
    [{ "windows-x64": { archiveURL: "https://example.org/" + name } }, "update server"]
  ])("does not install an unavailable or foreign release", async (targets, failure) => {
    const fetcher = vi.fn().mockResolvedValue(Response.json({ targets }))
    vi.stubGlobal("fetch", fetcher)
    await expect(windowsArchive()).rejects.toThrow(failure)
    expect(fetcher).toHaveBeenCalledTimes(1)
  })

  it("reports dependency setup and desktop startup before each buffered Windows command", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(sha256)))
    const events: string[] = []
    const provider = makeFakeSandboxProvider({
      id: "daytona",
      onExec: (_id, request) => {
        events.push(request.stdin ? "join" : "install")
        return { exitCode: 0, stdout: "", stderr: "" }
      }
    })
    await bootstrapMachine(
      provider,
      machine.providerMachineId,
      {
        platform: machine.platform,
        inviteCode,
        machineName: "Test",
        installEnvironment: { CODEVISOR_SERVER_ARCHIVE_BASE: "https://dev.example.org/build/" }
      },
      (_stream, line) => events.push(line)
    )
    const installed = provider.execs[0]?.request.script ?? ""
    expect(installed).toMatch(/setup-windows\.ps1[\s\S]*installed\.ok/)
    expect(events).toEqual([
      expect.stringMatching(/dependencies.*\n$/),
      "install",
      expect.stringMatching(/Starting Codevisor.*Windows desktop.*\n$/),
      "join"
    ])
  })

  it("never sends an invite to a machine whose installation failed", async () => {
    const fetcher = vi.fn().mockResolvedValue(new Response(sha256))
    vi.stubGlobal("fetch", fetcher)
    const provider = makeFakeSandboxProvider({
      id: "instabox",
      onExec: () => ({ exitCode: 1, stdout: "", stderr: "checksum mismatch" })
    })
    await expect(
      bootstrapMachine(provider, machine.providerMachineId, {
        platform: machine.platform,
        inviteCode,
        machineName: "Test",
        installEnvironment: { CODEVISOR_SERVER_ARCHIVE_BASE: "https://dev.example.org/build/" }
      })
    ).rejects.toThrow("checksum mismatch")
    expect(fetcher.mock.calls[0]?.[0]).toBe("https://dev.example.org/build/" + name + ".sha256")
    expect(provider.execs).toHaveLength(1)
    expect(provider.execs[0]?.request).toMatchObject({ shell: "powershell" })
    expect(JSON.stringify(provider.execs)).not.toContain(inviteCode)
  })

  it("identifies a timeout during Windows extraction even when the provider returns no logs", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(sha256)))
    const provider = makeFakeSandboxProvider({
      id: "instabox",
      onExec: () => ({ exitCode: 124, stdout: "", stderr: "" })
    })
    await expect(
      bootstrapMachine(
        { ...provider, definition: INSTABOX_DEFINITION },
        machine.providerMachineId,
        {
          platform: machine.platform,
          inviteCode,
          machineName: "Test",
          installEnvironment: { CODEVISOR_SERVER_ARCHIVE_BASE: "https://dev.example.org/build/" }
        }
      )
    ).rejects.toThrow(/InstaBox timed out.*unpacking.*Windows/)
    expect(provider.execs).toHaveLength(1)
  })

  it("identifies an InstaBox timeout after the Windows install has already succeeded", async () => {
    const provider = makeFakeSandboxProvider({
      id: "instabox",
      onExec: () => ({ exitCode: 124, stdout: "", stderr: "" })
    })
    await expect(
      bootstrapMachine(
        { ...provider, definition: INSTABOX_DEFINITION },
        machine.providerMachineId,
        {
          platform: machine.platform,
          preinstalled: true,
          inviteCode,
          machineName: "Test"
        }
      )
    ).rejects.toThrow(/InstaBox timed out.*Windows.*account/)
  })

  it("joins and wakes a preinstalled desktop without putting the invite or name in a command", async () => {
    const provider = makeFakeSandboxProvider({ id: "daytona" })
    const machineName = "Ada’s desktop '$(exit)' 工具"
    await bootstrapMachine(provider, machine.providerMachineId, {
      platform: machine.platform,
      preinstalled: true,
      inviteCode,
      machineName
    })
    expect(provider.execs).toHaveLength(1)
    const request = provider.execs[0]!.request
    expect(request.shell).toBe("powershell")
    expect(request.stdin).toBe(inviteCode + "\n")
    expect(request.script).not.toContain(inviteCode)
    expect(request.script).not.toContain(machineName)
    const waking = startServerRequest("win32")
    expect(waking.shell).toBe("powershell")
    expect(waking.stdin).toBeUndefined()
  })

  it("names the Windows sync timeout when a provider returns an empty exit 124", async () => {
    const provider = makeFakeSandboxProvider({
      id: "instabox",
      onExec: () => ({ exitCode: 124, stdout: "", stderr: "" })
    })
    const remote = sandboxRemote({ ...provider, definition: INSTABOX_DEFINITION }, machine)
    await expect(remote.request("PUT", "/v1/sync/mcps")).rejects.toThrow(
      /PUT \/v1\/sync\/mcps.*InstaBox.*timed out.*5 minutes/
    )
    await expect(remote.batch?.([{ method: "PUT", path: "/v1/sync/mcps" }])).rejects.toThrow(
      /syncing.*InstaBox.*timed out.*5 minutes/
    )
  })

  it("uses the actual Windows machine for JSON and binary requests under a Linux-default provider", async () => {
    const provider = makeFakeSandboxProvider({
      onExec: () => ({ exitCode: 0, stdout: '{"ok":true}', stderr: "" })
    })
    const remote = sandboxRemote(provider, machine)
    const body = { name: "Résumé", token: "private-sign-in" }
    expect(await remote.request("POST", "/v1/test", body)).toEqual({ ok: true })
    await remote.putBytes("/v1/sync/blobs/abc", Uint8Array.of(0, 255, 128))
    expect(provider.execs.map(({ request }) => request.shell)).toEqual(["powershell", "powershell"])
    expect(provider.execs.map(({ request }) => request.stdin)).toEqual([
      JSON.stringify(body),
      "AP+A"
    ])
    expect(provider.execs[0]?.request.script).not.toContain(body.token)
  })
})
