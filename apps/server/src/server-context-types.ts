import type { IncomingMessage, ServerResponse } from "node:http"
import type { Socket } from "node:net"
import type { Duplex } from "node:stream"

import type { AgentRuntimeService } from "@codevisor/agent-runtime"
import type { ScreenSharingRequest } from "@codevisor/api"
import type {
  EventEnvelope,
  ServerKind,
  SessionSummary,
  SessionUpdateGate,
  UpdateInfo
} from "@codevisor/api"
import type { AttachmentStore, CodevisorDatabaseService } from "@codevisor/db"
import type { FileService } from "@codevisor/files"
import type { GitHosts } from "@codevisor/git-hosts"
import type { CredentialSource } from "@codevisor/harness-manager"
import type { HarnessAuthManager } from "@codevisor/harness-manager"
import type { HarnessLifecycleManager } from "@codevisor/harness-manager"
import type { McpManager } from "@codevisor/mcp"
import type { NativeMcpManager } from "@codevisor/mcp"
import type { SkillStore } from "@codevisor/skills"
import type { TerminalManagerService } from "@codevisor/terminal"
import type { ServerUpdateChannel } from "@codevisor/updater"
import type { CheckoutService } from "@codevisor/worktrees"
import { Effect, PubSub, Schema } from "effect"

import type { SessionActivityController } from "./infra/active-work-sleep-inhibitor.js"
import type { BrowserProxy } from "./infra/browser-proxy.js"
import type { ClientControlBroker } from "./infra/client-control.js"
import type { SharedAccounts } from "./infra/shared-accounts.js"
import type { UsageLimitsCache } from "./infra/usage-limits-cache.js"
import type { PluginDiscovery } from "./plugins/discovery/plugin-discovery-boot.js"
import type { PluginEvents } from "./plugins/events/plugin-events.js"
import type { PluginCatalog } from "./plugins/plugin-catalog.js"
import type { PluginPlatform } from "./plugins/plugin-platform.js"
import type { RestartCoordinator } from "./restart-drain.js"
import type { AutoResumeScheduler } from "./routes/auto-resume-scheduler.js"
import type { OAuthReturns } from "./routes/oauth-returns.js"
import type { SignInHandoffs } from "./routes/sign-in-handoffs.js"
import type { DesktopClipboard } from "./routes/vnc-clipboard-bridge.js"
import type { Simulators } from "./simulators.js"
import type { StartupWork } from "./startup-progress.js"
import type { StorageMover } from "./storage/storage-mover.js"
import type { UpdateResumer } from "./update-resume.js"
import type { UpdateRun } from "./update-run.js"

export class ServerError extends Schema.TaggedErrorClass<ServerError>()("ServerError", {
  operation: Schema.String,
  message: Schema.String
}) {}

export interface CodevisorServerAuthConfig {
  readonly requireBearerToken: boolean
  readonly allowLocalhostWithoutAuth: boolean
}

export interface CodevisorServerUpdater {
  readonly check: (options?: {
    readonly force?: boolean
    readonly channel?: ServerUpdateChannel
  }) => Promise<UpdateInfo>
  readonly apply: (options?: { readonly channel?: ServerUpdateChannel }) => Promise<void>
}

export interface CodevisorServerConfig {
  readonly id: string
  readonly name: string
  readonly version: string
  readonly bootId: string
  readonly processId: number
  readonly appOwned: boolean
  readonly buildNumber?: number | undefined
  readonly sourceRevision?: string | undefined
  readonly serviceManaged: boolean
  readonly kind: ServerKind
  readonly host: string
  readonly port: number
  readonly directPathEnabled: boolean
  readonly worktreeNameStyle: "production" | "development"
  readonly auth: CodevisorServerAuthConfig
  readonly onShutdownRequested?: (() => void) | undefined
  readonly onStartupWork?: ((work: StartupWork) => void) | undefined
  readonly updater?: CodevisorServerUpdater | undefined
  readonly restartSnapshotPath?: string | undefined
  readonly pausedTurnsPath?: string | undefined
  readonly sandboxPausePath?: string | undefined
  readonly storageMovePath?: string | undefined
  readonly screenSharing?: ((request: ScreenSharingRequest) => Promise<unknown>) | undefined
  readonly desktops?: VNCDesktops | undefined
  readonly desktop?: import("./desktop/desktop-manager.js").DesktopManager | undefined
  readonly screen?: import("./desktop/screen-share.js").ScreenShare | undefined
  readonly simulators?: Simulators | undefined
  readonly sessionActivity?: SessionActivityController | undefined
  readonly cloud?: CloudServerControl | undefined
  readonly icon?: string | undefined
  readonly workspaceGit?: boolean | undefined
  readonly signInsFromCloud?: boolean | undefined
  readonly firstRunProjects?: FirstRunProjectsConfig | undefined
}

export interface FirstRunProjectsConfig {
  readonly dataDirectory: string
  readonly homeDirectory: string
  readonly platform: NodeJS.Platform
  readonly canReadFolder: (path: string) => Promise<boolean>
}

export interface ScreenSharingVNCConfig {
  readonly previewId?: string
  readonly size?: { readonly width: number; readonly height: number }
  readonly clipboard?: () => DesktopClipboard
  readonly audio?: { readonly subscribe: (send: (packet: string) => void) => () => void }
  readonly openStream?: () => Duplex
  readonly socket: string
  readonly name: string
  readonly desktop?: "xfce"
  readonly display?: number
  readonly xauthority?: string
  readonly defaultWidth?: number
  readonly defaultHeight?: number
  readonly screen?: true
}

export interface VNCDesktop {
  readonly displays: ReadonlyArray<ScreenSharingVNCConfig>
  readonly supportsPreviews?: true
  readonly respond: (request: ScreenSharingRequest) => Promise<unknown>
}

export interface VNCDesktops {
  readonly current: (target?: string) => VNCDesktop | undefined
  readonly relays?: import("./routes/vnc-relays.js").VNCRelays
  readonly viewerJoined?: (display: ScreenSharingVNCConfig) => void
}

export interface CloudServerControl {
  readonly deviceId: () => string | undefined
  readonly state: () => string | undefined
  readonly serverUrl?: () => string | undefined
  readonly managedBy: () => "app" | "external" | undefined
  readonly machineName?: () => string | undefined
  readonly connect: (
    serverUrl: string,
    sessionToken: string,
    options?: { readonly managedBy?: "app" | "external"; readonly machineName?: string }
  ) => Promise<string>
  readonly connectWithInvite?: (
    inviteCode: string,
    options?: { readonly managedBy?: "app" | "external"; readonly machineName?: string }
  ) => Promise<string>
  readonly invite?: (
    options?: import("@codevisor/cloud-client").MachineInviteOptions
  ) => Promise<import("@codevisor/cloud-client").MachineInvite>
  readonly removePeer?: (deviceId: string) => Promise<void>
  readonly machineRequest?: (
    method: string,
    path: string,
    body?: unknown,
    signal?: AbortSignal
  ) => Promise<unknown>
  readonly cloudFetch?: (input: string, init?: RequestInit) => Promise<Response>
  readonly disconnect: () => Promise<{ readonly removedFromAccount: boolean }>
  readonly close?: () => Promise<void>
  readonly acceptDirect?: (socket: import("@codevisor/cloud-client").CloudSocket) => boolean
  readonly machines?: () => ReadonlyArray<import("@codevisor/api").CloudMachinePresence> | undefined
  readonly requestGateway?: (
    deviceId: string,
    body: string,
    signal?: AbortSignal
  ) => Promise<import("@codevisor/cloud-client").GatewayExchange>
  readonly setDirectPaths?: (allowed: boolean) => import("@codevisor/net").PathPolicy | undefined
}

export interface CodevisorServerServices {
  readonly cloudSessions?: import("@codevisor/machine-routes").MachineSessionRoutes
  readonly notifyCloudChat?: import("@codevisor/runner/standalone").NotifyChat | undefined
  readonly sessionCwd?: (sessionId: string) => string | undefined
  readonly db: CodevisorDatabaseService
  readonly attachments: AttachmentStore
  readonly agents: AgentRuntimeService
  readonly terminal: TerminalManagerService
  readonly checkouts: CheckoutService
  readonly files: FileService
  readonly runnerEvents?: import("@codevisor/runner").RunnerEvents
  readonly turnStartSnapshotDeadline?: () => AbortSignal
  readonly gitHosts?: GitHosts
  readonly auth?: HarnessAuthManager
  readonly sharedAccounts?: SharedAccounts
  readonly credentialFerry?: ReadonlyArray<CredentialSource>
  readonly mcp?: McpManager
  readonly lifecycle?: HarnessLifecycleManager
  readonly nativeMcp?: NativeMcpManager
  readonly skills?: SkillStore
  readonly pluginCatalog?: PluginCatalog
  readonly pluginPlatform?: PluginPlatform
  readonly syncBlobs?: import("@codevisor/sync").BlobStore
  readonly toolIcons?: import("./infra/tool-icons.js").ToolIconStore
  readonly linkPreviews?: import("./infra/link-previews.js").LinkPreviewStore
  readonly whileRunnerStopped?: <A>(work: () => Promise<A>) => Promise<A>
  readonly machineStats?: import("./infra/machine-stats.js").MachineStatsSampler
  readonly machines?: import("./infra/machine-link.js").MachineLink
  readonly machineRoles?: import("@codevisor/cloud-client").MachineRoles
  readonly machineEnrollment?: import("./infra/machine-enrollment.js").MachineEnrollment
  readonly fleetTickets?: import("./infra/fleet-tickets.js").FleetTickets
  readonly sandboxes?: import("./routes/sandboxes.js").SandboxesService
  readonly usageLimits?: UsageLimitsCache
  readonly execTasks?: import("./infra/exec-tasks.js").ExecTasks
  readonly backgroundWork?: import("@codevisor/processes/background-work").BackgroundWork
  readonly remoteExecTasks?: import("./infra/remote-exec-tasks.js").RemoteExecTasks
  readonly mirrors?: import("@codevisor/files").MirrorStore
  readonly workspaceMirrors?: import("./infra/workspace-mirrors.js").WorkspaceMirrors
  readonly orphanSweep?: import("./infra/orphan-sweep.js").OrphanSweep
  readonly ios?: import("./ios-distribution/service.js").IOSService
  readonly voice?: import("./voice/voice-service.js").VoiceService
}

export interface RunningCodevisorServer {
  readonly url: string
  readonly host: string
  readonly port: number
  readonly close: Effect.Effect<void, ServerError>
}

export interface CodevisorServerApp {
  readonly handleConnect: (request: IncomingMessage, socket: Socket, head: Buffer) => void
  readonly handleRequest: (request: IncomingMessage, response: ServerResponse) => void
  readonly handleUpgrade: (request: IncomingMessage, socket: Socket, head: Buffer) => void
  readonly close: Effect.Effect<void, ServerError>
}

export interface PromptTurnRelease {
  queueItemId?: string
  readonly release: () => void
}

export interface RouteState {
  readonly clientControl: ClientControlBroker
  readonly browserProxy: BrowserProxy
  readonly pendingSessionCreates: Map<string, Promise<SessionSummary>>
  readonly pendingPromptActions: Set<string>
  readonly promptTurnReleases: Map<string, PromptTurnRelease>
  readonly gatedSessions: Map<string, string>
  readonly restartHeldSessions: Map<string, SessionUpdateGate>
  readonly restart: RestartCoordinator
  readonly updateRun: UpdateRun
  readonly storage: StorageMover
  readonly sandboxPauses: import("./sandbox-pause.js").SandboxPauses
  readonly updateResume: UpdateResumer
  readonly updateSignature: { value?: string }
  readonly oauthReturns: OAuthReturns
  readonly signInHandoffs: SignInHandoffs
  autoResume?: AutoResumeScheduler
  pluginEvents?: PluginEvents | undefined
  pluginDiscovery?: PluginDiscovery | undefined
  drainSessionQueue?: (sessionId: string) => Promise<void>
  announceExecTask?: (
    finished: import("@codevisor/api").ExecTaskEvent,
    machine: { readonly id: string; readonly name: string }
  ) => void
}

export class EventFanout {
  readonly sinks = new Set<(event: EventEnvelope) => void>()

  constructor(readonly pubsub: PubSub.PubSub<EventEnvelope>) {}

  publish(event: EventEnvelope): Effect.Effect<void> {
    const pubsub = this.pubsub
    const sinks = this.sinks
    return Effect.gen(function* () {
      yield* PubSub.publish(pubsub, event)
      yield* Effect.sync(() => {
        for (const sink of sinks) {
          sink(event)
        }
      })
    })
  }

  subscribe(sink: (event: EventEnvelope) => void): () => void {
    this.sinks.add(sink)
    return () => {
      this.sinks.delete(sink)
    }
  }
}

export const makeEventFanout: Effect.Effect<EventFanout> = Effect.map(
  PubSub.unbounded<EventEnvelope>({ replay: 256 }),
  (pubsub) => new EventFanout(pubsub)
)
