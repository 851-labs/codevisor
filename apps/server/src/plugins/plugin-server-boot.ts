import type { SessionEventOutbox } from "../routes/session-event-outbox.js"
import { publishSyncEntries } from "../routes/sync-reconcilers.js"
import type {
  CodevisorServerConfig,
  CodevisorServerServices,
  EventFanout,
  RouteState
} from "../server-context.js"
import { PLUGIN_ACCOUNTS_NAMESPACE } from "./accounts/plugin-account-store.js"
import { startPluginDiscovery } from "./discovery/plugin-discovery-boot.js"
import { startPluginEvents } from "./events/plugin-events-boot.js"
import { removeRetiredPlugins } from "./retired-plugins.js"

export const startPlugins = (
  services: CodevisorServerServices,
  fanout: EventFanout,
  routeState: RouteState,
  outbox: SessionEventOutbox,
  config: Pick<CodevisorServerConfig, "id" | "name">
): (() => void) => {
  const machine = { id: config.id, name: config.name }
  routeState.pluginEvents = startPluginEvents(services, fanout, outbox, machine)
  routeState.pluginDiscovery = startPluginDiscovery(
    services,
    fanout,
    routeState.pluginEvents,
    outbox,
    machine
  )
  const unsubscribeAccounts = services.pluginPlatform?.onAccountsChanged((entries) =>
    publishSyncEntries(services, fanout, PLUGIN_ACCOUNTS_NAMESPACE, entries)
  )
  const stopRetiredPluginRemoval = startRetiredPluginRemoval(services)
  return () => {
    routeState.pluginEvents?.close()
    routeState.pluginDiscovery?.close()
    unsubscribeAccounts?.()
    stopRetiredPluginRemoval()
  }
}

const startRetiredPluginRemoval = (services: CodevisorServerServices): (() => void) => {
  const { mcp, pluginPlatform, pluginCatalog } = services
  if (mcp === undefined || pluginPlatform === undefined || pluginCatalog === undefined)
    return () => undefined

  const deps = { mcp, accounts: pluginPlatform.accounts, catalog: pluginCatalog }
  let queue = Promise.resolve()
  const remove = () => {
    queue = queue
      .then(() => removeRetiredPlugins(deps))
      .catch((cause: unknown) => console.log(`Removing retired plugins failed: ${String(cause)}`))
  }
  remove()
  const unsubscribers = [
    mcp.subscribeServersChanged(remove),
    pluginPlatform.onAccountsChanged(remove)
  ]
  return () => {
    for (const unsubscribe of unsubscribers) unsubscribe()
  }
}
