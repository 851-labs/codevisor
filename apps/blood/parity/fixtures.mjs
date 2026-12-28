export function swiftFixtureDraft({
  width,
  height,
  scale,
  screen,
  sidebarWidth,
  inspectorWidth,
  sets,
  development = false,
  hoverFirstSection = false,
  inspectorOverflow = "none"
}) {
  const layout = { width, height, screen, sidebarWidth, inspectorWidth }
  validateLayout(layout, scale)
  const surfaces = selectSurfaces(sets, {
    titlebar: () => titlebar(layout),
    sidebar: () => sidebar(layout, development, hoverFirstSection),
    composer: () => composer(layout),
    inspector: () => inspector(layout, inspectorOverflow)
  })
  const slots = surfaces.flatMap((surface) => surface.slots)
  const slotArea = slots.reduce((sum, slot) => sum + slot.width * slot.height, 0)
  if (slotArea * 100 > width * height)
    throw new RangeError("Total slot area exceeds 1% of the frame.")

  return {
    reviewed: false,
    reference: { sha256: "", width: width * scale, height: height * scale },
    scale,
    slots,
    regions: surfaces.map((surface) => surface.region),
    budgets: exactBudgets()
  }
}

const titlebarHeight = 52
const toggleInset = 26
const actionDiameter = 26
const cardPadding = 12
const actionInset = cardPadding + actionDiameter / 2
const newChatPadding = 16

function validateLayout({ width, height, screen, sidebarWidth, inspectorWidth }, scale) {
  if (![1, 2].includes(scale)) throw new RangeError("Expected scale 1 or 2.")
  if (!["chat", "newChat"].includes(screen)) throw new TypeError("Expected chat or newChat.")
  const validWindow = between(width, 420, 2560) && between(height, 320, 1600)
  if (!validWindow)
    throw new RangeError("Expected logical window dimensions from 420x320 to 2560x1600.")

  const dockedSidebar = width >= 720 && between(sidebarWidth, 260, 360)
  if (sidebarWidth !== 0 && !dockedSidebar) throw new RangeError("Invalid docked sidebar width.")
  const inspectorLimit = Math.min(400, width - sidebarWidth - 320)
  const dockedInspector =
    screen === "chat" && width >= 960 && between(inspectorWidth, 220, inspectorLimit)
  if (inspectorWidth !== 0 && !dockedInspector)
    throw new RangeError("Invalid docked inspector width.")
}

function between(value, min, max) {
  return Number.isSafeInteger(value) && value >= min && value <= max
}

function selectSurfaces(sets, builders) {
  if (!Array.isArray(sets) || !sets.length) throw new TypeError("Select at least one icon set.")
  if (new Set(sets).size !== sets.length) throw new TypeError("Duplicate icon set.")
  return Array.from(sets, (name) => {
    if (typeof name !== "string" || !Object.hasOwn(builders, name))
      throw new TypeError("Unknown icon set.")
    return builders[name]()
  })
}

function titlebar({ width, sidebarWidth, inspectorWidth, screen }) {
  const region = area("titlebar", 0, 0, width - inspectorWidth, titlebarHeight)
  const slots = [toggle("titlebar.sidebar", sidebarToggleCenter(sidebarWidth))]
  if (screen === "chat" && !inspectorWidth)
    slots.push(toggle("titlebar.inspector", width - toggleInset))
  return { region, slots }
}

function sidebarToggleCenter(width) {
  if (!width) return 114
  if (width < 264) return 230
  return width - toggleInset
}

function toggle(name, center) {
  return icon(name, center, titlebarHeight / 2, 24, 23)
}

function sidebar({ sidebarWidth }, development, hoverFirstSection) {
  if (!sidebarWidth) throw new RangeError("The sidebar set requires a docked sidebar.")
  if (typeof development !== "boolean" || typeof hoverFirstSection !== "boolean")
    throw new TypeError("Expected boolean sidebar states.")

  const rowTop = titlebarHeight + 8
  const iconCenter = 10 + 10 + 18 / 2
  const badgeHeight = 30
  const newChatHeight = 28
  const newChatTop = rowTop + (development ? badgeHeight + 1 : 0)
  const sectionTop = newChatTop + newChatHeight
  const slots = []
  if (development) slots.push(icon("sidebar.development", iconCenter, rowTop + badgeHeight / 2, 22))
  slots.push(icon("sidebar.newChat", iconCenter, newChatTop + newChatHeight / 2, 20))
  if (hoverFirstSection)
    slots.push(icon("sidebar.disclosure", sidebarWidth - 30, sectionTop + 20, 16))

  const bottom = sectionTop + (hoverFirstSection ? 32 : 0)
  return {
    region: area("sidebar", 0, titlebarHeight, sidebarWidth, bottom - titlebarHeight),
    slots
  }
}

function composer({ width, height, sidebarWidth, inspectorWidth, screen }) {
  const available = width - sidebarWidth - inspectorWidth
  const { cardWidth, bottom } = composerCard(screen, available, height)
  const left = Math.round(sidebarWidth + (available - cardWidth) / 2)
  const center = bottom - actionInset
  const controlsHeight = 2 * actionInset
  return {
    region: area("composer", left, bottom - controlsHeight, cardWidth, controlsHeight),
    slots: [
      icon("composer.attach", left + actionInset, center, 18),
      icon("composer.send", left + cardWidth - actionInset, center, 16)
    ]
  }
}

function composerCard(screen, available, height) {
  if (screen === "chat") {
    const horizontalPadding = 24
    const cardWidth = Math.min(880, available) - 2 * horizontalPadding
    return { cardWidth, bottom: height - 16 }
  }

  const cardWidth = Math.min(720, available - 2 * newChatPadding)
  const heading = 30 + 22
  const editor = 16 + 2 * 6
  const card = 2 * cardPadding + editor + 10 + actionDiameter
  const runPickers = 8 + 28
  const free = height - titlebarHeight - 2 * newChatPadding - heading - card - runPickers
  const above = (2 * free) / 5
  const bottom = Math.round(titlebarHeight + newChatPadding + above + heading + card)
  return { cardWidth, bottom }
}

function inspector({ width, inspectorWidth }, overflow) {
  if (!inspectorWidth) throw new RangeError("The inspector set requires a docked inspector.")
  if (!["none", "left", "right", "both"].includes(overflow))
    throw new TypeError("Expected inspector overflow none, left, right or both.")

  const left = width - inspectorWidth
  const tabHeight = 27 + 2 * 8
  const center = titlebarHeight + tabHeight / 2
  const chevronInset = 6 + 20 / 2
  const infoInset = 10 + 10 + 12 / 2
  const slots = [toggle("inspector.toggle", left + toggleInset)]
  if (overflow === "right") slots.push(icon("inspector.info", left + infoInset, center, 16))
  if (overflow === "left" || overflow === "both")
    slots.push(icon("inspector.scrollLeft", left + chevronInset, center, 14, 16))
  if (overflow === "right" || overflow === "both")
    slots.push(icon("inspector.scrollRight", width - chevronInset, center, 14, 16))
  return { region: area("inspector", left, 0, inspectorWidth, titlebarHeight + tabHeight), slots }
}

function icon(name, centerX, centerY, width, height = width) {
  const x = Math.round(centerX - width / 2)
  const y = Math.round(centerY - height / 2)
  return { name, x, y, width, height }
}

function area(name, x, y, width, height) {
  return { name, x, y, width, height, budgets: exactBudgets() }
}

function exactBudgets() {
  const exact = { mae: 0, changed: 0, changedPercent: 0, max: 0, p99: 0 }
  return { raw: { ...exact }, nonIcon: { ...exact } }
}
