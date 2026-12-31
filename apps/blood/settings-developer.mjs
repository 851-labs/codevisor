import { randomUUID } from "node:crypto"
import { isDeepStrictEqual } from "node:util"

import { validId } from "./records.mjs"
import { serverPreferences } from "./server-preferences.mjs"

export async function serverReport(get) {
  const server = serverPreferences(await get("sync/settings"))
  const availability = await featureAvailability(get)
  if (availability.voice_enabled) server.voice_enabled = true
  if (availability.feed_enabled) server.feed_enabled = true
  if (availability.ios_distribution) server.ios_distribution = true
  return { ok: true, route: "@server-preferences", server }
}

const flagsPath = "feature-flags"
const settingsPath = "sync/settings"
const channelKey = "updateChannel"
const channels = new Map([
  ["stable", "Stable"],
  ["alpha", "Alpha"]
])
const scope = "Changes can sync to other Codevisor apps and machines on your account."
const channelDetails =
  "Stable offers tested releases. Alpha follows the newest builds from main and may be unstable."
const channelScope =
  "This preference affects future Codevisor app and server updates. Machine settings can override it."
const updateNotice =
  "Blood releases are separate. This panel never checks for, downloads or installs updates. Wait for any updates in progress to finish."
const features = [
  {
    id: "connectedAgents",
    title: "Connected Agents",
    detail: "Shows the MCP URL and connected agents in Account settings on Mac."
  },
  {
    id: "developerMode",
    title: "Developer Mode",
    detail: "Adds developer tools such as the debug overlay to the Mac command palette."
  },
  {
    id: "feed",
    title: "Feed",
    detail:
      "Adds a Feed where your agents and bots post short updates with screenshots and videos, and you can reply, like and @mention them."
  },
  {
    id: "iosDistribution",
    title: "iOS Distribution",
    detail:
      "Controls chat tools for building and installing signed iPhone apps from a Mac. Requires Xcode, an Apple Developer team and Codevisor Cloud. Changing this flag refreshes tools without building or installing an app."
  },
  {
    id: "sentryIntegrationPlugin",
    title: "Sentry Integration Plugin",
    detail:
      "When on, shows an experimental plugin for instant events from Sentry organizations with the Codevisor integration. When off, shows the plugin that polls every 30 seconds."
  },
  {
    id: "voice",
    title: "Voice",
    detail:
      "Controls access to Voice settings and bot calls in supported apps. Calls require your own OpenAI API key."
  }
]

export const featureFlagPaths = features.map(({ id }) => flagsPath + "/" + id)

export async function developerPanel(context) {
  const { get, write } = context
  const server = identity(context.info)
  if (!server)
    return { title: "Developer", note: "Connect to a local Codevisor server.", groups: [] }
  let current
  let deviceId

  function verifyServer(info) {
    ensure(isDeepStrictEqual(identity(info), server))
  }

  async function read() {
    verifyServer(context.info)
    const [flags, channel] = await Promise.allSettled([readFlags(get), readChannel(get)])
    verifyServer(context.info)
    return { flags: flags.value, channel: channel.value }
  }

  function render(snapshot) {
    current = snapshot
    const reload = async () => {
      claim(snapshot)
      return render(await read())
    }
    let editor
    if (typeof write === "function" && context.write === write) {
      editor = {
        flag: (flag) => save(snapshot, () => flagRequest(get, flag)),
        channel: (value) => {
          deviceId ??= randomUUID()
          return save(snapshot, () => channelRequest(get, snapshot.channel, value, deviceId))
        }
      }
    }
    return page(snapshot, editor, reload)
  }

  function claim(snapshot) {
    if (current !== snapshot) throw new Error("Refresh Developer before trying again.")
    current = undefined
  }

  async function save(snapshot, prepare) {
    claim(snapshot)
    let request
    try {
      verifyServer(await get("info"))
      request = await prepare()
      verifyServer(context.info)
      ensure(context.write === write)
    } catch {
      throw new Error("Couldn’t verify the current setting. Refresh Developer and try again.")
    }

    try {
      const receipt = await write("PUT", request.path, request.body, 200)
      request.verifyReceipt(receipt)
      const saved = await read()
      request.verifySaved(saved)
      verifyServer(await get("info"))
      verifyServer(context.info)
      return render(saved)
    } catch {
      throw new Error("Couldn’t confirm the change. Refresh Developer to check what was saved.")
    }
  }

  return render(await read())
}

function identity(info) {
  if (info?.kind !== "local" || !validId(info.id) || !validId(info.machineId)) return undefined
  const { id, machineId, version, cloudDeviceId } = info
  if (typeof version !== "string" || !version.trim()) return undefined
  if (cloudDeviceId !== undefined && !validId(cloudDeviceId)) return undefined
  return { id, machineId, version, cloudDeviceId }
}

function page({ flags, channel }, editor, reload) {
  const access = editor ? scope : "Read-only. Open in interactive mode to change these settings."
  return {
    title: "Developer",
    note: access,
    ...availabilityFromFlags(flags),
    groups: [
      {
        title: "App Version",
        rows: [channelRow(channel, editor)],
        note: channelScope + " " + updateNotice
      },
      {
        title: "Experimental Features",
        rows: features.map((feature) => flagRow(feature, flags, editor)),
        note: "These are server flags. Enable Voice to show its settings. Enable iOS Distribution to see signed builds in chat. The debug overlay requires the main Mac app."
      }
    ],
    actions: [{ title: "Refresh", run: reload }]
  }
}

function channelRow(channel, editor) {
  const title = "Update channel"
  if (!channel) {
    return {
      title,
      value: "Unavailable",
      detail: "Couldn’t verify the synced channel. Try Refresh."
    }
  }
  const selected = channel.entry?.value
  const value = channels.get(selected) ?? "Not synced"
  const label = selected
    ? "Synced preference."
    : "No preference is synced. The Mac default is Stable."
  const row = { title, value, detail: label + " " + channelDetails }
  if (!editor) return row

  const actions = []
  for (const [key, name] of channels) {
    if (key === selected) continue
    const prompt = selected
      ? `Switch the synced update channel from ${value} to ${name}?`
      : `Set the synced update channel to ${name}?`
    actions.push({
      title: "Use " + name,
      confirm: [prompt, channelDetails, scope, channelScope, updateNotice].join(" "),
      change: () => editor.channel(key)
    })
  }
  return { ...row, actions }
}

function flagRow({ id, title, detail }, flags, editor) {
  if (!flags) return { title, value: "Unavailable", detail: "Couldn’t verify flags. Try Refresh." }
  const flag = flags.get(id)
  if (!flag) return { title, value: "Unsupported", detail: "This server doesn’t offer this flag." }
  const checked = flag.enabled
  if (!editor) return { title, detail, checked, value: checked ? "On" : "Off" }

  const verb = checked ? "Turn Off" : "Turn On"
  const toggle = {
    title: verb,
    confirm: `${verb} ${title}? ${scope} ${detail}`,
    change: () => editor.flag(flag)
  }
  return { title, detail, checked, actions: [toggle] }
}

function ensure(condition) {
  if (!condition) throw new Error("Invalid developer settings.")
}

function flagState(item) {
  const { id, title, description, enabled } = item
  ensure(validId(id) && typeof enabled === "boolean")
  ensure(typeof title === "string" && title.length <= 512 && title.trim())
  ensure(typeof description === "string" && description.length <= 2048)
  return { id, title, description, enabled }
}

export async function developerEnabled(get) {
  const flags = await readFlags(get)
  return flags.get("developerMode")?.enabled === true
}

export async function voiceEnabled(get) {
  const flags = await readFlags(get)
  return flags.get("voice")?.enabled === true
}

export async function feedEnabled(get) {
  const flags = await readFlags(get)
  return flags.get("feed")?.enabled === true
}

export async function iosDistributionEnabled(get) {
  const flags = await readFlags(get)
  return flags.get("iosDistribution")?.enabled === true
}

export async function connectedAgentsEnabled(get) {
  const flags = await readFlags(get)
  return flags.get("connectedAgents")?.enabled === true
}

export async function featureAvailability(get) {
  const flags = await readFlags(get).catch(() => undefined)
  return availabilityFromFlags(flags)
}

function availabilityFromFlags(flags) {
  return {
    voice_enabled: flags?.get("voice")?.enabled === true,
    feed_enabled: flags?.get("feed")?.enabled === true,
    ...(flags?.get("iosDistribution")?.enabled === true ? { ios_distribution: true } : {})
  }
}

async function readFlags(get) {
  const response = await get(flagsPath)
  ensure(Array.isArray(response?.flags) && response.flags.length <= 256)
  const seen = new Set()
  const flags = new Map()
  for (const item of response.flags) {
    const flag = flagState(item)
    const key = flag.id.toLowerCase()
    ensure(!seen.has(key))
    seen.add(key)
    flags.set(flag.id, flag)
  }
  return flags
}

async function flagRequest(get, flag) {
  const latest = await readFlags(get)
  ensure(isDeepStrictEqual(latest.get(flag.id), flag))
  const enabled = !flag.enabled
  const expected = { ...flag, enabled }
  return {
    path: flagsPath + "/" + flag.id,
    body: { enabled },
    verifyReceipt: (receipt) => ensure(isDeepStrictEqual(flagState(receipt), expected)),
    verifySaved: ({ flags }) => ensure(isDeepStrictEqual(flags?.get(flag.id), expected))
  }
}

export async function readChannel(get) {
  return channelState(await get(settingsPath))
}

function channelState(document) {
  serverPreferences(document)
  const matches = document.entries.filter((item) => item.key === channelKey)
  ensure(matches.length <= 1)
  const entry = matches[0]
  if (entry && !entry.deleted) ensure(channels.has(entry.value))
  if (!entry) return {}
  const value = entry.deleted ? undefined : entry.value
  return { entry: { value, timestamp: structuredClone(entry.timestamp) } }
}

function nextTimestamp(entries, deviceId) {
  let wallMs = Date.now()
  let counter = 0
  for (const { timestamp } of entries) {
    if (timestamp.wallMs < wallMs) continue
    if (timestamp.wallMs > wallMs) counter = 0
    wallMs = timestamp.wallMs
    counter = Math.max(counter, timestamp.counter + 1)
  }
  ensure(Number.isSafeInteger(counter))
  return { wallMs, counter, deviceId }
}

async function channelRequest(get, previous, value, deviceId) {
  const document = await get(settingsPath)
  const current = channelState(document)
  ensure(isDeepStrictEqual(current.entry, previous.entry))
  const timestamp = nextTimestamp(document.entries, deviceId)
  const expected = { value, timestamp }
  return {
    path: settingsPath,
    body: { entries: [{ key: channelKey, value, timestamp: { ...timestamp } }] },
    verifyReceipt: (receipt) => ensure(isDeepStrictEqual(channelState(receipt).entry, expected)),
    verifySaved: ({ channel }) => ensure(isDeepStrictEqual(channel?.entry, expected))
  }
}
