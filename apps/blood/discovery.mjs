export function discoverModels(load, { manual = false } = {}) {
  const route = "@models"
  let result
  let generation = 0
  function begin() {
    const id = ++generation
    result = { route, ok: true, waiting: true }
    load().then(
      (catalog) => {
        if (generation === id) result = { route, ok: true, catalog }
      },
      () => {
        if (generation === id) result = { route, ok: false }
      }
    )
  }
  if (!manual) begin()
  function lookup() {
    if (manual) return result ?? { route, ok: false }
    if (!result) begin()
    const reply = result
    if (!reply.ok) result = undefined
    return reply
  }
  lookup.refresh = begin
  return lookup
}
