import { execFile } from "node:child_process"
import { readFile, rm, open } from "node:fs/promises"
import { join } from "node:path"

import {
  atomicWriteJson,
  forgetClaudeProfileLogin,
  makeSharedCredentialVault,
  OAuthRefreshRejected,
  OAuthRefreshUnavailable,
  SharedCredentialError,
  readClaudeMachineLogin,
  readNativeOAuth,
  refreshSharedOAuth,
  signOutClaudeMachineLogin,
  withClaudeRefreshLock
} from "@codevisor/harness-manager"
import type {
  ClaudeMachineLoginOptions,
  CredentialCoordinator,
  SharedCredentialVaultConfig,
  SharedOAuthHarness,
  SharedTokenBundle
} from "@codevisor/harness-manager"
import {
  managedTokenFetch,
  type ManagedOAuthClients,
  McpRefreshRejected,
  McpRefreshUnavailable,
  refreshOAuthGrant
} from "@codevisor/mcp"
import { Schema } from "effect"

import { errorCode } from "../unknown-values.js"
import type { MachineClaudeLogin } from "./claude-login-takeover.js"
import { claudeMachineLocation } from "./claude-machine-location.js"
import { makeCredentialCoordinator } from "./credential-coordinator.js"
import { pointerVault, type CloudSignIns, type PointerVault } from "./credential-pointers.js"

const Receipt = Schema.Struct({ operationId: Schema.String, sealed: Schema.String })

export const sharedAccountVault = (
  dataDir: string,
  provided?: CredentialCoordinator,
  options: Partial<Pick<SharedCredentialVaultConfig, "rotate" | "now" | "elapsed" | "wait">> = {}
) => {
  const coordinator = makeCredentialCoordinator({ dataDir })
  const path = (id: string) => join(dataDir, "shared-credentials", `${id}.receipt.json`)
  return makeSharedCredentialVault({
    coordinate: provided ?? coordinator,
    ...(provided ? {} : { readCached: coordinator.cached }),
    rotate: refreshSharedOAuth,
    ...options,
    log: (line) => console.error(line),
    receipt: {
      read: async (id) => {
        try {
          return Schema.decodeUnknownSync(Receipt)(JSON.parse(await readFile(path(id), "utf8")))
        } catch (cause) {
          if (errorCode(cause) === "ENOENT") return undefined
          throw cause
        }
      },
      write: async (id, value) => {
        await atomicWriteJson(path(id), value)
        for (const location of [path(id), join(dataDir, "shared-credentials")]) {
          const handle = await open(location, "r")
          try {
            await handle.sync()
          } finally {
            await handle.close()
          }
        }
      },
      remove: (id) => rm(path(id), { force: true })
    }
  })
}

export const rotateOAuthGrant = async (
  bundle: SharedTokenBundle,
  now: () => number = Date.now,
  clients?: ManagedOAuthClients
): Promise<SharedTokenBundle> => {
  if (!isOAuthGrantKind(bundle)) throw new SharedCredentialError("reauthenticate")
  try {
    const client = bundle.credential?.managedClient
    let request = fetch
    if (typeof client === "string") {
      if (!clients) throw new OAuthRefreshUnavailable("Cloud sign-in unavailable")
      const exchange = managedTokenFetch({ client, clients }, fetch)
      request = (url, init) => exchange(url instanceof Request ? url.url : url, init)
    }
    const refreshed = await refreshOAuthGrant(
      { ...bundle, harnessId: "mcp", ownership: "managed" },
      { now, fetch: request }
    )
    return { ...refreshed, harnessId: bundle.harnessId }
  } catch (cause) {
    if (cause instanceof McpRefreshRejected) throw new OAuthRefreshRejected(400, cause.code)
    if (cause instanceof McpRefreshUnavailable) throw new OAuthRefreshUnavailable(cause.detail)
    throw cause
  }
}

const isOAuthGrantKind = (bundle: SharedTokenBundle): boolean =>
  (bundle.harnessId === "mcp" || bundle.harnessId === "plugin") &&
  bundle.ownership === "managed" &&
  bundle.authMethod !== "apiKey"

export const mcpCredentialVault = (
  dataDir: string,
  provided?: CredentialCoordinator,
  now: () => number = Date.now,
  leaseWait: Partial<Pick<SharedCredentialVaultConfig, "elapsed" | "wait">> = {},
  cloud?: CloudSignIns,
  clients?: ManagedOAuthClients
): PointerVault =>
  pointerVault(
    sharedAccountVault(dataDir, provided, {
      rotate: (bundle) => rotateOAuthGrant(bundle, now, clients),
      now,
      ...leaseWait
    }),
    cloud
  )

const nativeExec: ClaudeMachineLoginOptions["exec"] = (command, args, { input, ...options }) =>
  new Promise((resolve, reject) => {
    const child = execFile(
      command,
      [...args],
      { ...options, encoding: "utf8" },
      (error, stdout, stderr) => {
        if (error) reject(error)
        else resolve({ stdout, stderr })
      }
    )
    child.stdin?.end(input)
  })

export const discoverNativeAccount = (
  harnessId: SharedOAuthHarness,
  directory: string,
  isDefault: boolean,
  managed: boolean,
  env: NodeJS.ProcessEnv
) =>
  readNativeOAuth({
    harnessId,
    directory,
    isDefault,
    ownership: managed ? "managed" : "external",
    env,
    exec: nativeExec
  })

export const forgetNativeProfileLogin = (directory: string, env: NodeJS.ProcessEnv) =>
  forgetClaudeProfileLogin({
    directory,
    env,
    platform: process.platform,
    exec: nativeExec
  })

export const nativeClaudeMachine =
  (dataDir: string) =>
  (env: NodeJS.ProcessEnv): MachineClaudeLogin => {
    const location = claudeMachineLocation(env, dataDir)
    const options = { location, env, exec: nativeExec, platform: process.platform }
    return {
      read: () => readClaudeMachineLogin(options),
      whileLocked: (body) => withClaudeRefreshLock(location.directory, body),
      signOut: () => signOutClaudeMachineLogin(options)
    }
  }
