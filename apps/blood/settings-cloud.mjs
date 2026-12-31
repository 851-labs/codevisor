import { isDeepStrictEqual } from "node:util"

import { personalAccount } from "./cloud-email.mjs"
import { localProfile } from "./local-profile.mjs"
import { pluginConsent } from "./plugin-consent.mjs"
import { identifier } from "./question-fields.mjs"
import { accountPanel } from "./settings-account.mjs"
import { computerPage, settingsComputers } from "./settings-computers.mjs"
import { agentAccess } from "./settings-connected-agents.mjs"
import { machinesPanel } from "./settings-machines.mjs"
import { pluginsPanel } from "./settings-plugins.mjs"
import { sandboxConsentPanel } from "./settings-sandbox-consent.mjs"

function scope(userId) {
  if (userId === null) return null
  const key = "https://cloud.codevisor.dev|" + userId
  if (!identifier(userId) || /[|\s]/u.test(userId) || !identifier(key))
    throw new Error("Invalid Cloud account")
  return key
}

export function cloudPanels(
  { mode, cloud, record, storage, checkMachine, signal, connect, connections, settingsConfirmed },
  context
) {
  const secure = typeof context.write === "function" && context.secureFields === true
  const personal = secure && mode === "interactive" && typeof cloud === "function"
  const queue =
    context.write && storage
      ? pluginConsent(() => localProfile(storage, "plugin-consent")())
      : undefined
  const port = secure ? record.port : undefined
  const legacy = (_, setup) =>
    pluginsPanel({
      ...context,
      setup,
      signInPort: port,
      blockedPublishers: () => [],
      consent: queue
    })
  if (!personal) return { account: accountPanel, plugins: legacy, machines: machinesPanel }

  async function native(op, fields = {}) {
    signal.throwIfAborted()
    await checkMachine()
    signal.throwIfAborted()
    const result = await cloud(op, fields)
    signal.throwIfAborted()
    await checkMachine()
    signal.throwIfAborted()
    return result
  }

  async function flush(userId) {
    if (!queue || userId === null) return
    let failed = false
    await queue.flush(scope(userId), async (body) => {
      if (failed) throw new Error("Deferred plugin consent")
      const result = await native("consent", { userId, body }).catch(() => undefined)
      if (result?.ok === true) return
      const error = new Error("Couldn’t sync consent")
      if (result?.status === 400) error.status = 400
      else failed = true
      throw error
    })
  }

  async function accountRequest(op, fields) {
    const result = await native(op, fields)
    if (!result?.user?.id) return result
    await flush(result.user.id).catch(() => undefined)
    const agents = await agentAccess(context.get, native, result.user.id)
    return { ...result, agents }
  }

  async function preferences() {
    const { userId, blockedPublishers } = await native("preferences")
    const account = scope(userId)
    if (
      !Array.isArray(blockedPublishers) ||
      (!account && blockedPublishers.length) ||
      !blockedPublishers.every(
        (item) => typeof item === "string" && /^[a-z0-9][a-z0-9.-]{0,199}$/.test(item)
      )
    )
      throw new Error("Invalid preferences")
    return {
      userId,
      account,
      blockedPublishers: Array.from(new Set(blockedPublishers)).toSorted((a, b) =>
        a.localeCompare(b)
      )
    }
  }

  async function plugins(_, setup) {
    const policy = await preferences().catch(() => undefined)
    if (!policy) {
      return {
        title: "Plugins",
        note: "Couldn’t verify Cloud plugin preferences. Check your connection or open Account to refresh your sign-in.",
        actions: [{ title: "Try Again", run: () => plugins(undefined, setup) }]
      }
    }
    const { userId, account, blockedPublishers } = policy
    if (!setup) await flush(userId).catch(() => undefined)
    const active = async () => {
      if (!isDeepStrictEqual(policy, await preferences()))
        throw new Error("Cloud account or publisher settings changed")
    }

    async function recordConsent(method, draft) {
      await active()
      const id = queue[method](draft, account)
      await flush(userId).catch(() => undefined)
      return id
    }

    function connected() {
      if (setup || !userId || !settingsConfirmed || !connections) return []
      const peers = () => connections()?.settings?.() ?? []
      if (!peers().some((p) => p.plugins)) return []
      return settingsComputers(context, peers, "plugins", settingsConfirmed)
        .slice(1)
        .map((computer) => ({
          title: computer.label,
          actions: [
            {
              title: "View Plugins",
              run: async () => {
                await active()
                const client = await computer.access()
                const page = await show(client, { machineName: computer.label })
                computer.current()
                return computerPage(computer, page, () => plugins())
              }
            }
          ]
        }))
    }

    function show(client, extra) {
      const remote = client.connectedComputer
      return pluginsPanel({
        ...client,
        ...extra,
        setup,
        get: async (path) => {
          const signIn = path.endsWith("/sign-in")
          if (remote && signIn && !settingsConfirmed())
            throw new Error("Confirm the sign-in check.")
          if (signIn) await active()
          const result = await client.get(path)
          if (path.startsWith("plugins/catalog")) await active()
          return result
        },
        signInPort: remote ? undefined : port,
        blockedPublishers: () => blockedPublishers,
        consent: queue && {
          record: (item) => recordConsent("record", item),
          recordCustom: (input) => recordConsent("recordCustom", input)
        },
        write: async (...args) => {
          await active()
          return client.write(...args)
        }
      })
    }
    return show(context, { connected })
  }

  const account = () =>
    accountPanel({ ...context, personal: (back) => personalAccount(accountRequest, back) })
  const machines = () => machinesPanel({ ...context, cloud: native, storage, signal, connect })
  const sandboxes = () => sandboxConsentPanel(context, native)
  return { account, plugins, machines, sandboxes }
}
