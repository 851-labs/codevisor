export function discoverModels(load) {
  const route = "@models"
  let result
  function begin() {
    result = { route, ok: true, waiting: true }
    load().then(
      (catalog) => {
        result = { route, ok: true, catalog }
      },
      () => {
        result = { route, ok: false }
      }
    )
  }
  begin()
  return () => {
    if (!result) begin()
    const reply = result
    if (!reply.ok) result = undefined
    return reply
  }
}
