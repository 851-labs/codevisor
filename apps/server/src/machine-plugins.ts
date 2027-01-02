import { FEED_FEATURE_FLAG } from "@codevisor/api"
import type { CodevisorDatabaseService } from "@codevisor/db"
import { makeMcpManager, type McpManager, type McpManagerConfig } from "@codevisor/mcp"
import { pluginAuthoringSkill } from "@codevisor/plugins"
import { attachingFilesSkill, type SkillStore } from "@codevisor/skills"

import type { CloudInbox } from "./infra/cloud-inbox.js"
import { CloudSandboxError } from "./infra/cloud-sandbox-client.js"
import { cloudSignIns, type CloudSignIns } from "./infra/credential-pointers.js"
import { enabledFeatureFlags } from "./infra/feature-flags.js"
import type { MachineLink } from "./infra/machine-link.js"
import { mcpCredentialVault } from "./infra/shared-account-storage.js"
import { isDevInstance, makePluginCatalog, type PluginCatalog } from "./plugins/plugin-catalog.js"
import {
  makePluginPlatform,
  managedOAuthClients,
  type PluginPlatform
} from "./plugins/plugin-platform.js"
import {
  bootPluginCatalog,
  bootPluginOAuth,
  initializeOptionalServerFeature
} from "./serve-boot.js"
import type { CloudServerControl } from "./server-context-types.js"
import { field } from "./unknown-values.js"

export interface ManagedPluginOptions {
  readonly db: CodevisorDatabaseService
  readonly machine: { readonly id: string; readonly name: string }
  readonly dataDir: string
  readonly cloud: CloudServerControl
  readonly machines: MachineLink
  readonly inbox: CloudInbox
  readonly skills: SkillStore
}

export interface MachinePlugins {
  readonly mcp: McpManager
  readonly pluginPlatform: ManagedPluginPlatform
  readonly pluginCatalog: PluginCatalog
}

interface ManagedPluginPlatform extends PluginPlatform {
  readonly onCredentialRejected: (listener: (credentialId: string) => void) => () => void
}

interface ServerPluginOptions
  extends
    Omit<ManagedPluginOptions, "skills">,
    Pick<McpManagerConfig, "ios" | "launchEnvironment" | "makeComputerProvider" | "tellBrowsers"> {
  readonly skills: SkillStore | undefined
  readonly serverKind: "local" | "remote"
  readonly port: number
  readonly fromCloud: CloudSignIns | undefined
}

export const makeManagedPlugins = (options: ManagedPluginOptions): MachinePlugins => {
  const { fromCloud, onCredentialRejected } = managedSignIns(options.cloud)
  const pluginCatalog = makePluginCatalog({
    dev: isDevInstance(process.env),
    execPath: process.execPath,
    enabledFlags: () => enabledFeatureFlags(options.db),
    ...(options.cloud.cloudFetch === undefined ? {} : { fetch: options.cloud.cloudFetch })
  })
  const { makeMcp, pluginPlatform } = preparePlugins(
    { ...options, port: 0, serverKind: "remote", fromCloud },
    pluginCatalog
  )
  const accountSource: PluginPlatform["accountSource"] = {
    list: pluginPlatform.accounts.choices,
    meta: async (serverId, accountId) => {
      const meta = await pluginPlatform.accountSource.meta(serverId, accountId)
      if (meta === undefined) throw new Error("This plugin account is unavailable")
      return meta
    }
  }
  return {
    mcp: makeMcp(accountSource),
    pluginPlatform: { ...pluginPlatform, accountSource, onCredentialRejected },
    pluginCatalog
  }
}

export const makeServerPlugins = (options: ServerPluginOptions) => {
  const pluginCatalog = bootPluginCatalog(options.db, options.cloud)
  const { makeMcp, pluginPlatform } = preparePlugins(options, pluginCatalog)
  const mcp = initializeOptionalServerFeature("MCP", makeMcp)
  return { mcp, pluginPlatform, pluginCatalog }
}

const preparePlugins = (options: ServerPluginOptions, catalog: PluginCatalog) => {
  const { db, machine, dataDir, cloud, machines, inbox, skills, fromCloud, port } = options
  const serverId = machine.id
  const baseUrl = `http://127.0.0.1:${port}`
  const clients = managedOAuthClients({ cloud })
  const vault = mcpCredentialVault(dataDir, undefined, Date.now, {}, fromCloud, clients)
  const pluginPlatform = makePluginPlatform({
    db,
    serverId,
    vault,
    catalog,
    cloud,
    inbox,
    localBaseUrl: baseUrl,
    ...bootPluginOAuth(dataDir)
  })

  const makeMcp = (accounts = pluginPlatform.accountSource): McpManager => {
    const mcp = makeMcpManager({
      db,
      dataDir,
      baseUrl,
      serverId,
      machine,
      remoteInvoker: machines.invoke,
      feed: { enabled: async () => (await enabledFeatureFlags(db)).has(FEED_FEATURE_FLAG) },
      ...(options.ios === undefined ? {} : { ios: options.ios }),
      oauthVault: vault,
      accounts,
      ...pluginPlatform.mcpOAuth,
      packagedSkills: packagedSkills(),
      catalog: catalog.resolver,
      ...(skills === undefined ? {} : { skillSource: skills }),
      serverKind: options.serverKind,
      makeComputerProvider: options.makeComputerProvider,
      tellBrowsers: options.tellBrowsers,
      ...(options.launchEnvironment === undefined
        ? {}
        : { launchEnvironment: options.launchEnvironment })
    })
    pluginPlatform.attachMcp(mcp)
    return mcp
  }

  return { makeMcp, pluginPlatform }
}

const packagedSkills = () =>
  [
    initializeOptionalServerFeature("File delivery skill", attachingFilesSkill),
    initializeOptionalServerFeature("Plugin skill", () => pluginAuthoringSkill())
  ].filter((skill) => skill !== undefined)

const managedSignIns = (cloud: CloudServerControl) => {
  const request = cloud.machineRequest
  if (request === undefined) throw new Error("Managed plugins require a Cloud machine connection")

  const listeners = new Set<(credentialId: string) => void>()
  const onCredentialRejected: ManagedPluginPlatform["onCredentialRejected"] = (listener) => {
    listeners.add(listener)
    return () => listeners.delete(listener)
  }
  const token: CloudSignIns["token"] = (id, rejected) =>
    cloudSignIns({
      request: async (method, path, body) => {
        try {
          return await request(method, path, body)
        } catch (cause) {
          const status = field(cause, "status")
          if (status !== 403 && status !== 404 && status !== 409) throw cause

          for (const listener of listeners) listener(id)
          throw new CloudSandboxError(409, "Cloud no longer grants this sign-in")
        }
      }
    }).token(id, rejected)

  return { fromCloud: { token }, onCredentialRejected }
}
