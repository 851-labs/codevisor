function favorites(entries) {
  return entries.map(({ harnessID, modelValue }) => ({ harness: harnessID, model: modelValue }))
}

export function pickerSettings(store, interactive) {
  let catalog = []
  function load() {
    try {
      return { favorites: favorites(store.load()), can_favorite: interactive }
    } catch {
      return { favorite_error: true, can_favorite: interactive }
    }
  }

  function models(reply) {
    if (reply?.route === "@models-refresh" && reply.ok) catalog = []
    if (reply?.route === "@models" && reply.ok && Array.isArray(reply.catalog))
      catalog = reply.catalog
  }

  function change(line) {
    const route = "@favorite"
    const failure = { route, ok: false }
    if (!interactive || !line.startsWith("@favorite:") || line.length > 4096) return failure
    try {
      const { harness, model, favorite } = JSON.parse(line.slice(10))
      if (typeof favorite !== "boolean") return failure
      const providers = catalog.filter((p) => p.id === harness)
      if (providers.length !== 1 || providers[0].models.filter((m) => m.id === model).length !== 1)
        return failure
      const entries = store.set({ harnessID: harness, modelValue: model, favorite })
      return { route, ok: true, favorites: favorites(entries), harness, model, favorite }
    } catch {
      return failure
    }
  }

  return { load, models, change }
}
