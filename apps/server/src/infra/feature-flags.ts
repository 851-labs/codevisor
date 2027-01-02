import {
  DICTATION_FEATURE_FLAG,
  IOS_DISTRIBUTION_FLAG,
  FEATURE_FLAGS_NAMESPACE,
  FEED_FEATURE_FLAG,
  VOICE_FEATURE_FLAG,
  type FeatureFlagState
} from "@codevisor/api"
import type { CodevisorDatabaseService } from "@codevisor/db"
import type { SyncEntryRecord, SyncMergeResult } from "@codevisor/sync"
import { Effect } from "effect"

import { openSyncStamps } from "./sync-ledger.js"

interface FeatureFlagDefinition {
  readonly id: string
  readonly title: string
  readonly description: string
}

export const featureFlagCatalog: ReadonlyArray<FeatureFlagDefinition> = [
  {
    id: "connectedAgents",
    title: "Connected Agents",
    description:
      "Adds Connected Agents to Account settings, with the MCP URL to add Codevisor to Claude, ChatGPT or any MCP client and the agents you've connected."
  },
  {
    id: "developerMode",
    title: "Developer Mode",
    description:
      "Adds a Developer section to the command palette with tools such as the debug overlay."
  },
  {
    id: DICTATION_FEATURE_FLAG,
    title: "Dictation",
    description:
      "Adds a microphone to the message field that writes down what you say. Where the computer can't do that itself, the sound goes to OpenAI and needs your own API key."
  },
  {
    id: FEED_FEATURE_FLAG,
    title: "Feed",
    description:
      "Adds a Feed where your agents and bots post short updates with screenshots and videos, and you can post, reply and @mention them."
  },
  {
    id: IOS_DISTRIBUTION_FLAG,
    title: "iOS Distribution",
    description:
      "Build and install signed iPhone apps from chat using Xcode on your Mac. Requires an Apple Developer Program team and Codevisor Cloud."
  },
  {
    id: "sentryIntegrationPlugin",
    title: "Sentry Integration Plugin",
    description:
      "Shows the unreleased Sentry plugin that gets instant events from Sentry organizations that installed the Codevisor integration, in place of the Sentry plugin that checks Sentry every 30 seconds."
  },
  {
    id: VOICE_FEATURE_FLAG,
    title: "Voice",
    description:
      "Adds a Voice section to Settings and a call button to bot chats, so you can talk to a bot out loud. Needs your own OpenAI API key."
  }
]

const isKnownFlag = (id: string): boolean => featureFlagCatalog.some((flag) => flag.id === id)

type FlagDatabase = Pick<CodevisorDatabaseService, "getSyncEntries">

export const featureFlagStates = async (
  db: FlagDatabase
): Promise<ReadonlyArray<FeatureFlagState>> => {
  const enabled = await enabledFeatureFlags(db)
  return featureFlagCatalog.map((flag) => ({ ...flag, enabled: enabled.has(flag.id) }))
}

export const enabledFeatureFlags = async (db: FlagDatabase): Promise<ReadonlySet<string>> => {
  const entries = await Effect.runPromise(db.getSyncEntries(FEATURE_FLAGS_NAMESPACE))
  return new Set(entries.filter(isEnabled).map((entry) => entry.key))
}

export const enabledKnownFeatureFlags = async (db: FlagDatabase): Promise<ReadonlySet<string>> =>
  new Set([...(await enabledFeatureFlags(db))].filter(isKnownFlag))

export const setFeatureFlag = async (
  db: Pick<CodevisorDatabaseService, "getSyncEntries" | "mergeSyncEntries">,
  serverId: string,
  id: string,
  enabled: boolean
): Promise<SyncMergeResult> => {
  const entries = await Effect.runPromise(db.getSyncEntries(FEATURE_FLAGS_NAMESPACE))
  const stamps = openSyncStamps({ serverId }, entries)
  return Effect.runPromise(
    db.mergeSyncEntries(FEATURE_FLAGS_NAMESPACE, [stamps.entry(id, enabled)])
  )
}

const isEnabled = (entry: SyncEntryRecord): boolean =>
  entry.value === true && entry.deleted !== true
