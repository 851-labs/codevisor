import { createRequire } from "node:module"
import { fileURLToPath } from "node:url"

const sharp = createRequire(new URL("../server/package.json", import.meta.url))("sharp")
const catalog = new URL(
  "../../packages/swift/CodevisorUI/Sources/CodevisorUI/Resources/BotsEmptyCrew.xcassets/",
  import.meta.url
)
const scale = 2
const leaderSide = 152 * scale
const companionSide = 116 * scale
const overlap = 40 * scale
const leaderLeft = companionSide - overlap
const width = leaderSide + 2 * leaderLeft
const channels = 4
const background = "#0000"

export async function botCrew() {
  const figures = await Promise.all([
    figure("left", companionSide, 0),
    figure("right", companionSide, width - companionSide),
    figure("leader", leaderSide, leaderLeft)
  ])

  const create = { width, height: leaderSide, channels, background }
  return sharp({ create }).composite(figures).raw().toBuffer()
}

async function figure(member, side, left) {
  const name = `bots-empty-crew-${member}`
  const path = fileURLToPath(new URL(`${name}.imageset/${name}.png`, catalog))
  const input = await sharp(path)
    .resize(side, side, { fit: "contain", background })
    .ensureAlpha()
    .raw()
    .toBuffer()

  const raw = { width: side, height: side, channels }
  return { input, raw, left, top: leaderSide - side }
}
