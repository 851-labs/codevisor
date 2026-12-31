import { botLogReader } from "./bot-log-reader.mjs"
import { botDirectory } from "./bots.mjs"
import { feedReader } from "./feed-reader.mjs"
import { featureAvailability } from "./settings-developer.mjs"
import { voiceChannel } from "./voice-channel.mjs"

export async function botReader(
  { info, checkedRead: get, mode, live, storage },
  { rooms, frame, view, actions, post, write, files },
  connections
) {
  const managed = mode === "interactive" && live && !frame
  const bots = botDirectory(
    info,
    get,
    actions?.delivery,
    managed ? post : undefined,
    !frame,
    actions?.questions,
    rooms
  )
  const logs = !frame && botLogReader(info, bots, get)
  const peers = () => connections?.()?.feeds() ?? []
  const feed =
    !frame &&
    mode &&
    feedReader({ get, storage, info, files, peers, write: managed ? write : undefined })
  const media = feed
    ? {
        lookup(token, thumbnail) {
          return feed.media.lookup(token, thumbnail) ?? bots.media.lookup(token, thumbnail)
        }
      }
    : bots.media
  function readBot(id) {
    if (feed && id.startsWith("@feed:")) return feed.request(id)
    if (rooms && /^(?:info|media|links):bot:[a-z0-9_-]{1,128}:[a-z0-9_-]{1,128}$/i.test(id))
      return rooms.panel(id)
    if (logs && id.startsWith("@bot-log:")) return logs.poll(id)
    if (logs && id.startsWith("info:bot:")) return logs.info(id)
    if (id === "@bot-choices") return bots.choices()
    if (id === "@bot-portraits") return bots.portraits()
    if (id.startsWith("@bot-jump:")) return bots.jump(id.slice("@bot-jump:".length))
    if (id === "@bots") return bots.load()
    if (id.startsWith("bot-history:")) return bots.earlier(id)
    if (id.startsWith("bot:")) return bots.open(id)
    if (/^(?:info|media|links):bot:/.test(id)) return bots.panel(id)
    return undefined
  }
  const calls = managed && process.platform === "darwin" && voiceChannel(bots, get, write)
  if (calls) {
    view.bot_calls = true
    Object.assign(view, await featureAvailability(get))
  } else if (mode === "read-only" && !frame) {
    const flags = await featureAvailability(get)
    view.feed_enabled = flags.feed_enabled
    if (flags.ios_distribution) view.ios_distribution = true
  }
  return { bots, readBot, calls, media }
}
