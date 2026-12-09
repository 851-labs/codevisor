import { homedir } from "node:os"
import { join } from "node:path"

import { CLAUDE_AGENT_PROVIDER } from "@codevisor/adapter-opencode"
import type { HarnessAccountContext } from "@codevisor/agent-runtime"
import type { HarnessAccount } from "@codevisor/api"
import type { CodevisorDatabaseService } from "@codevisor/db"
import {
  parseProviderOAuth,
  SharedCredentialError,
  piAuthPath,
  openCodeAuthPath,
  type ProviderOAuthHarness,
  type SharedCredentialVault
} from "@codevisor/harness-manager"
import { latestSyncTimestamp, nextSyncTimestamp } from "@codevisor/sync"
import { Effect, Schema } from "effect"

import { isRecord } from "../unknown-values.js"
import { pointerVault, type CloudSignIns } from "./credential-pointers.js"
import type { SharedAccountStore } from "./shared-account-store.js"
import type { SharedClaudeAgent } from "./shared-claude-agent.js"
import type { OpenCode2Deps } from "./shared-provider-opencode2.js"
import { makeSharedProviderRuntime, readProviderDocument } from "./shared-provider-runtime.js"
import {
  isProviderHarness,
  makeSharedProviderStore,
  providerDigest,
  providerProfile,
  providerSlot,
  type SharedProviderStore
} from "./shared-provider-store.js"

const ProviderSource = Schema.Struct({
  fingerprint: Schema.String,
  subject: Schema.String,
  organizationId: Schema.optionalKey(Schema.String),
  credential: Schema.optionalKey(Schema.Struct({ id: Schema.String, key: Schema.String }))
})
const isProviderSource = Schema.is(ProviderSource)

export const makeSharedProviderAccounts = (options: {
  db: CodevisorDatabaseService
  store: SharedAccountStore
  vault: SharedCredentialVault
  cloud?: CloudSignIns | undefined
  serverId: string
  dataDir: string
  baseUrl: string
  environment: () => Promise<NodeJS.ProcessEnv>
  openCode2?: OpenCode2Deps
  claudeAgent?: SharedClaudeAgent
}) => {
  const { db, dataDir, environment, claudeAgent } = options
  let store: SharedProviderStore | undefined
  const vault = pointerVault(options.vault, options.cloud, async (credentialId) => {
    const row = await store?.byCredential(credentialId)
    return row === undefined
      ? undefined
      : { harnessId: row.harnessId, subject: row.subject, organizationId: row.organizationId }
  })
  const providerStore = makeSharedProviderStore({ ...options, vault })
  store = providerStore
  const runtime = makeSharedProviderRuntime({ ...options, vault, store: providerStore })
  const profileId = (harness: ProviderOAuthHarness, id: string) => providerProfile(db, harness, id)
  const claudeAgentFor = (harness: ProviderOAuthHarness, provider = CLAUDE_AGENT_PROVIDER) =>
    harness === "opencode" && provider === CLAUDE_AGENT_PROVIDER ? claudeAgent : undefined
  const nativePath = (
    harness: ProviderOAuthHarness,
    env: NodeJS.ProcessEnv,
    profile = "default"
  ) => {
    const home = env.HOME ?? homedir()
    if (harness === "pi") return piAuthPath(env)
    if (harness === "grok-build") return join(env.GROK_HOME ?? join(home, ".grok"), "auth.json")
    return openCodeAuthPath(
      profile === "default"
        ? env
        : {
            ...env,
            XDG_DATA_HOME: join(dataDir, "harness-profiles", "opencode", profile, "data")
          }
    )
  }
  const discover = async (harness: ProviderOAuthHarness, profile: string) => {
    const document = await readProviderDocument(nativePath(harness, await environment(), profile))
    for (const [id, credential] of Object.entries(document)) {
      const provider = harness === "grok-build" ? "xai" : id
      const bundle = parseProviderOAuth(harness, provider, credential, "external")
      if (!bundle) continue
      const slot = providerSlot(harness, profile, provider)
      const sourceKey = `source:${slot}`
      const fingerprint = providerDigest(JSON.stringify(credential))
      const stored = await store.local(sourceKey)
      const previous = isProviderSource(stored) ? stored : undefined
      if (previous?.fingerprint === fingerprint) continue
      const sameSource =
        previous &&
        previous.organizationId === bundle.organizationId &&
        (previous.subject === bundle.subject ||
          (previous.subject.startsWith("grant:") && bundle.subject.startsWith("grant:")))
      if (!sameSource || !previous.credential) {
        await store.save({ ...bundle, harnessId: harness }, profile, false)
        const record = await store.get(slot)
        await store.setLocal(sourceKey, {
          fingerprint,
          subject: bundle.subject,
          ...(bundle.organizationId ? { organizationId: bundle.organizationId } : {}),
          ...(record?.subject === bundle.subject ? { credential: record.credential } : {})
        })
        continue
      }
      const active = (await store.get(slot))?.credential.id === previous.credential.id
      if (active && bundle.ownership === "external")
        await vault.publishExternal(previous.credential, {
          ...bundle,
          subject: previous.subject
        })
      await store.setLocal(sourceKey, { ...previous, fingerprint })
    }
  }
  let reconciling: Promise<void> | undefined
  const reconcile = (): Promise<void> => {
    reconciling ??= (async () => {
      const profiles = (await Effect.runPromise(db.listHarnessAccounts("opencode"))).filter(
        (account) => account.profileKind === "managed"
      )
      const sources: [ProviderOAuthHarness, string][] = [
        ["pi", "default"],
        ["opencode", "default"],
        ["grok-build", "default"],
        ...profiles.map((account) => ["opencode", account.id] as [ProviderOAuthHarness, string])
      ]
      for (const [harness, profile] of sources) {
        try {
          await discover(harness, profile)
        } catch {}
      }
    })().finally(() => {
      reconciling = undefined
    })
    return reconciling
  }
  return {
    store,
    runtime,
    reconcile,
    ...(claudeAgent === undefined ? {} : { claudeAgent }),
    account: async (account: HarnessAccount): Promise<HarnessAccount> => {
      await reconcile()
      const row = await store.get(providerSlot("grok-build", "default", "xai"))
      const { email: _email, detail: _detail, authMethod: _method, ...base } = account
      const unsigned: HarnessAccount = {
        ...base,
        label: "Grok",
        authState: "unauthenticated",
        isActive: true,
        canLogin: true,
        canLogout: false
      }
      if (!row) return unsigned
      try {
        const token = await vault.token(row.credential)
        return {
          ...unsigned,
          authState: "authenticated",
          authMethod: token.authMethod ?? "oauth",
          canLogout: true,
          label:
            token.authMethod === "apiKey"
              ? `API key ••••${token.accessToken.slice(-4)}`
              : (token.email ?? "Grok"),
          ...(token.email ? { email: token.email } : {})
        }
      } catch (cause) {
        return {
          ...unsigned,
          authState: "expired",
          canLogout: true,
          detail:
            cause instanceof SharedCredentialError
              ? cause.message
              : "Account sync is unavailable. Try again."
        }
      }
    },
    capture: async (
      harness: ProviderOAuthHarness,
      id: string,
      provider: string,
      credential: unknown
    ) => {
      const bundle = parseProviderOAuth(harness, provider, credential, "managed")
      if (!bundle) return false
      await reconcile()
      const profile = await profileId(harness, id)
      await store.save({ ...bundle, harnessId: harness }, profile, true)
      const global = await store.get(providerSlot(harness, profile, provider))
      if (
        !(
          global?.subject === bundle.subject &&
          global.organizationId === bundle.organizationId &&
          harness !== "grok-build"
        )
      )
        return true
      const namespace = "harness-credentials"
      const entries = await Effect.runPromise(db.getSyncEntries(namespace))
      let key: string
      if (harness === "pi") {
        key = "pi-auth"
      } else if (profile === "default") {
        key = "opencode-auth"
      } else {
        key = `opencode-profile:${profile}`
      }
      const saved = entries.find((entry) => entry.key === key && !entry.deleted)
      if (typeof saved?.value !== "string") return true
      const document: unknown = JSON.parse(saved.value)
      if (!isRecord(document) || document[provider] === undefined) return true
      const { [provider]: _removed, ...remaining } = document
      await Effect.runPromise(
        db.mergeSyncEntries(namespace, [
          {
            key,
            value: JSON.stringify(remaining),
            timestamp: nextSyncTimestamp(options.serverId, latestSyncTimestamp(entries), Date.now())
          }
        ])
      )
      return true
    },
    configured: async (harness: ProviderOAuthHarness, id: string) => {
      await reconcile()
      const profile = await profileId(harness, id)
      const providers = (await store.records(harness, profile)).map((row) => row.providerId)
      if (await claudeAgentFor(harness)?.linked(profile)) providers.push(CLAUDE_AGENT_PROVIDER)
      return providers
    },
    disabled: async (harness: ProviderOAuthHarness, id: string) => {
      const profile = await profileId(harness, id)
      const configured = new Set(
        (await store.records(harness, profile)).map((row) => row.providerId)
      )
      return (await store.knownProviders(harness, profile)).filter(
        (providerId) => !configured.has(providerId)
      )
    },
    remove: async (harness: ProviderOAuthHarness, id: string, provider: string) => {
      const profile = await profileId(harness, id)
      const agent = claudeAgentFor(harness, provider)
      if (agent !== undefined) return agent.unlink(profile)
      return store.remove(harness, profile, provider)
    },
    context: async (
      account: HarnessAccount,
      base: HarnessAccountContext
    ): Promise<HarnessAccountContext> => {
      const harness = account.harnessId
      if (!isProviderHarness(harness)) return base
      await reconcile()
      const profile = await profileId(harness, account.id)
      const env = await environment()
      const claude = await claudeAgentFor(harness)?.launch(profile)
      return runtime.materialize(
        harness,
        profile,
        nativePath(harness, env, profile),
        base,
        { ...env, ...base.env },
        claude
      )
    }
  }
}
