import { generalPreferences } from "./general-preferences.mjs"
import { modelFavorites } from "./model-favorites.mjs"
import { pickerSettings } from "./picker-settings.mjs"
import { projectPackets, projectRoute } from "./project-packets.mjs"
import { sandboxRoute } from "./sandbox-request.mjs"

export function readerSession(
  client,
  { profiles, palette, icons, pages, checkout, updates, interactive }
) {
  const snapshot = client?.snapshot ?? { workspaces: [] }
  const browsing = snapshot.connection === "read-only"
  const picker = client && pickerSettings(modelFavorites(profiles), interactive && !browsing)
  const navigation = {
    checkout,
    ...snapshot,
    updates,
    ...picker?.load(),
    ...icons,
    files: palette.files,
    dark_files: palette.darkFiles,
    image_art: palette.imageArt,
    pages
  }
  const packets = projectPackets()
  async function open(route) {
    if (projectRoute(route)) return packets.take(route)
    const joining = route === "@machines" || route.startsWith("@join:") || sandboxRoute(route)
    const read = joining && client.fleet ? client.fleet.open : client.open
    const reply = await read(route)
    if (route === "@bots") client.memory?.offer(reply)
    picker.models(reply)
    if (reply.entries) palette.decorate(reply.entries)
    if (reply.links) palette.decorate(reply.links.map((link) => link.tab))
    return interactive ? packets.pack(reply) : reply
  }
  if (!interactive) return { navigation, open }
  const settings = generalPreferences(profiles)
  const options = { navigation: packets.launch(navigation), ...settings.load() }
  if (!client) return { options, callbacks: { preferences: settings.change, offline: true } }

  const markup = browsing ? undefined : client.markup
  if (markup && client.files) options.navigation.can_markup = true
  return {
    options,
    open,
    callbacks: {
      files: browsing ? undefined : client.files,
      markup,
      picture: client.picture,
      chatFile: client.chatFile,
      thumbnail: client.thumbnail,
      video: client.video,
      original: client.original,
      workspaceOriginal: client.workspaceOriginal,
      close: client.close,
      peer: browsing ? undefined : client.fleet?.resolve,
      call: browsing ? undefined : client.call,
      botForm: packets.wrap(client.botForm),
      addProject: packets.wrap(client.addProject),
      submit: client.submit,
      dismissBot: browsing ? undefined : client.dismissBot,
      draft: browsing ? undefined : client.draft,
      selection: client.memory?.change,
      defaults: browsing ? undefined : client.defaults,
      saveDocument: browsing ? undefined : client.saveDocument,
      answer: client.answer,
      queue: client.queue,
      goal: browsing ? undefined : client.goal,
      stop: client.stop,
      retry: browsing ? undefined : client.retry,
      config: client.config,
      plan: browsing ? undefined : client.plan,
      relative: browsing ? undefined : client.relative,
      fork: browsing ? undefined : client.fork,
      mode: browsing ? undefined : client.mode,
      start: client.start,
      preferences: settings.change,
      favorite: picker.change,
      pin: client.pin,
      section: client.section,
      star: packets.wrap(client.star),
      rename: client.rename,
      attention: client.attention,
      botRead: client.botRead,
      archive: client.archive,
      toggle: client.toggle
    }
  }
}
