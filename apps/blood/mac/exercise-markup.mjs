import assert from "node:assert/strict"

export async function exerciseMarkup(request, navigation, asset) {
  const editable = navigation.connection === "interactive"
  assert.equal(navigation.can_markup === true, editable)
  const key = asset?.id ?? "d711ac98-aba3-444b-8969-3dfba69aac1c"
  const stroke = { tool: "pen", ink: "green", width: 1, points: [{ x: 0.25, y: 0.5 }] }
  const packet = { key, delivered: false, strokes: [stroke] }
  const denied = { route: "@stage", ok: false }
  assert.deepEqual(await request("@markup", { ...packet, delivered: true }), denied)
  assert.deepEqual(await request("@markup", { ...packet, strokes: [] }), denied)
  const reply = await request("@markup", packet)
  if (!editable) {
    assert.deepEqual(reply, denied)
    return
  }
  assert.equal(reply.ok, true)
  assert.equal(reply.route, "@stage")
  assert.equal(reply.asset.name, asset.name.slice(0, -4) + " annotated.png")
  assert.notEqual(reply.asset.id, asset.id)
  assert.notEqual(reply.asset.rgba, asset.rgba)
  assert.deepEqual([reply.asset.width, reply.asset.height], [asset.width, asset.height])
  const removed = await request("@stage", { path: "", release: reply.asset.id })
  assert.deepEqual(removed, { route: "@stage", ok: true })
}
