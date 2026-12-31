import { botLogReader } from "./bot-log-reader.mjs"
import { botDirectory } from "./bots.mjs"
import { voiceEnabled } from "./settings-developer.mjs"
import { voiceChannel } from "./voice-channel.mjs"

export async function botReader(
  { info, checkedRead: get, mode, live },
  { rooms, frame, view, actions, post, write }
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
  function readBot(id) {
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
    view.voice_enabled = await voiceEnabled(get).catch(() => false)
  }
  return { bots, readBot, calls }
}
