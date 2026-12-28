export function inSavedOrder(items, order, keyOf) {
  if (!order?.length) return items
  const byKey = new Map(items.map((item) => [keyOf(item), item]))
  const known = order.filter((key) => byKey.has(key))
  const slots = new Set(known)
  let index = 0
  return items.map((item) => {
    if (!slots.has(keyOf(item))) return item
    return byKey.get(known[index++])
  })
}

export function moveSection(prefs, visible, { action, key, anchor }) {
  const index = visible.indexOf(key)
  if (index < 0) return undefined
  if (action === "up") anchor = visible[index - 1]
  if (action === "down") anchor = visible[index + 1]

  const before = action === "before" || action === "up"
  const order = move(prefs.order, visible, key, anchor, before)
  if (!order) return undefined
  prefs.order = order
  return key
}

export function moveWorkspace(prefs, rows, identities, { action, workspace, key, anchor }) {
  const member = identities.verified.get(workspace)
  const source = rows.find((row) => row.id === workspace)?.section
  if (!member || !source) return undefined

  let order
  if (anchor) {
    const target = identities.verified.get(anchor)
    if (!target) return undefined
    const { saved, visible } = workspaceOrder(prefs, rows, identities, key)
    order = move(saved, visible, member, target, action === "before")
    if (!order) return undefined
    if (order === saved) return key
  }

  if (source !== key) retainSourceOrder(prefs, rows, identities, source, member)
  if (!anchor || source !== key) assignWorkspace(prefs, member, key)
  if (order) saveOrder(prefs, key, order)
  return key
}

function retainSourceOrder(prefs, rows, identities, source, member) {
  const { saved, visible } = workspaceOrder(prefs, rows, identities, source)
  if (!saved.includes(member)) return
  const retained = includeArrivals(saved, visible)
  if (retained.length > saved.length) saveOrder(prefs, source, retained)
}

function assignWorkspace(prefs, member, section) {
  prefs.members = prefs.members.filter((item) => item.key !== member)
  prefs.members.push({ key: member, section })
  if (prefs.workspaceOrder) {
    prefs.workspaceOrder = prefs.workspaceOrder.filter(
      (item) => item.key !== member || item.section === section
    )
  }
}

function workspaceOrder(prefs, rows, { registered, verified }, section) {
  const entries = prefs.workspaceOrder ?? []
  const saved = entries.filter((item) => item.section === section).map((item) => item.key)
  const known = new Set(saved)
  const visible = []
  for (const row of rows) {
    if (row.section !== section) continue
    const key = registered.get(row.id)
    if (verified.has(row.id) || known.has(key)) visible.push(key)
  }
  return { saved, visible }
}

function saveOrder(prefs, section, order) {
  const placed = new Set(order)
  const previous = prefs.workspaceOrder ?? []
  prefs.workspaceOrder = previous.filter((item) => !placed.has(item.key))
  for (const key of order) prefs.workspaceOrder.push({ key, section })
}

function move(saved, visible, key, anchor, before) {
  const target = visible.indexOf(anchor)
  if (target < 0 || key === anchor) return undefined
  if (visible[target + (before ? -1 : 1)] === key) return saved

  const order = includeArrivals(saved, visible).filter((item) => item !== key)
  order.splice(order.indexOf(anchor) + (before ? 0 : 1), 0, key)
  return order
}

function includeArrivals(saved, visible) {
  const order = saved.slice()
  let next = 0
  for (const key of visible) {
    const index = order.indexOf(key, next)
    if (index < 0) order.splice(next, 0, key)
    else next = index
    next++
  }
  return order
}
