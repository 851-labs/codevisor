import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"

import {
  makeSharedCredentialVault,
  SharedCredentialError,
  withoutRefreshToken,
  type SharedCredentialVault,
  type SharedTokenBundle
} from "@codevisor/harness-manager"
import { describe, expect, it, onTestFinished, vi } from "vitest"

import { CloudSandboxError, type CloudSandboxClient } from "./cloud-sandbox-client.js"
import {
  cloudSignIns,
  pointerVault,
  signsInFromCloud,
  type CloudSignIns
} from "./credential-pointers.js"

const sealed = { id: "sealed-credential-0001", key: "k".repeat(43) }
const cloud = { id: "cloud-credential-00001", cloud: true as const }

const machineBundle: SharedTokenBundle = {
  harnessId: "codex",
  subject: "alice",
  accessToken: "machine-access",
  refreshToken: "machine-refresh",
  expiresAt: 1,
  ownership: "managed"
}

const unused = async (): Promise<never> => {
  throw new Error("not used")
}

const vaultWith = () => {
  const token = vi.fn(async () => machineBundle)
  const revoke = vi.fn(async () => {})
  const publishExternal = vi.fn(async () => {})
  const vault: SharedCredentialVault = {
    ...makeSharedCredentialVault({
      coordinate: unused,
      rotate: unused,
      receipt: { read: unused, write: unused, remove: unused }
    }),
    token,
    revoke,
    publishExternal
  }
  return { revoke, publishExternal, vault }
}

const clientAnswering = (answer: () => Promise<unknown>): CloudSandboxClient => ({
  identity: async () => undefined,
  request: answer,
  putText: async () => {},
  putBytes: async () => {}
})

describe("credential pointers", () => {
  it("serves sealed sign-ins from the machine and cloud sign-ins from the cloud", async () => {
    const machine = vaultWith()
    const fromCloud: SharedTokenBundle = {
      ...withoutRefreshToken(machineBundle),
      accessToken: "cloud-access"
    }
    const signIns: CloudSignIns = { token: vi.fn(async () => fromCloud) }
    const vault = pointerVault(machine.vault, signIns)

    expect(await vault.token(sealed)).toBe(machineBundle)
    expect(await vault.token(cloud, "stale")).toBe(fromCloud)
    expect(signIns.token).toHaveBeenCalledWith(cloud.id, "stale")
  })

  it("keeps a refresh token the cloud sends by mistake out of the sandbox", async () => {
    const signIns = cloudSignIns(clientAnswering(async () => machineBundle))
    const garbled = cloudSignIns(clientAnswering(async () => ({ accessToken: 1 })))

    const current = await signIns.token(cloud.id)

    expect(current.accessToken).toBe("machine-access")
    expect(current).not.toHaveProperty("refreshToken")
    await expect(garbled.token(cloud.id)).rejects.toMatchObject({ reason: "offline" })
  })

  it("never revokes or republishes a sign-in the cloud owns", async () => {
    const machine = vaultWith()
    const vault = pointerVault(machine.vault, undefined)

    await vault.revoke(cloud)
    await vault.publishExternal(cloud, machineBundle)
    expect(machine.revoke).not.toHaveBeenCalled()
    expect(machine.publishExternal).not.toHaveBeenCalled()
    await expect(vault.token(cloud)).rejects.toMatchObject({ reason: "reauthenticate" })
  })

  it("asks to sign in again when the cloud refuses the sign-in, and reports offline otherwise", async () => {
    const refused = cloudSignIns(
      clientAnswering(async () => {
        throw new CloudSandboxError(409, "Sign in to this account again on one of your machines")
      })
    )
    const down = cloudSignIns(
      clientAnswering(async () => {
        throw new CloudSandboxError(503, "Account sync is unavailable")
      })
    )

    await expect(refused.token(cloud.id)).rejects.toEqual(
      new SharedCredentialError("reauthenticate")
    )
    await expect(down.token(cloud.id)).rejects.toMatchObject({ reason: "offline" })
  })

  it("stays a cloud sandbox across restarts that lose the environment", async () => {
    const dataDir = await mkdtemp(join(tmpdir(), "cloud-sign-ins-"))
    onTestFinished(() => rm(dataDir, { recursive: true, force: true }))

    expect(signsInFromCloud(dataDir, {})).toBe(false)
    expect(signsInFromCloud(dataDir, { CODEVISOR_CLOUD_SIGN_INS: "1" })).toBe(true)
    expect(signsInFromCloud(dataDir, {})).toBe(true)
  })
})
