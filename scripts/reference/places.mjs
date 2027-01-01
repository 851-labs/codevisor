const inkStep = 24
const wordGap = 14
const lineGap = 2
const smallestWidth = 12
const smallestHeight = 5
const tallest = 40
const reach = { across: 6, down: 24 }
const clearGain = 0.6

const gray = ({ pixels, width }, x, y) => {
  const at = (y * width + x) * 4
  return pixels[at] * 0.3 + pixels[at + 1] * 0.59 + pixels[at + 2] * 0.11
}

const isInk = (image, x, y) => {
  const here = gray(image, x, y)
  const left = gray(image, Math.max(0, x - 1), y)
  const above = gray(image, x, Math.max(0, y - 1))
  return Math.max(Math.abs(here - left), Math.abs(here - above)) > inkStep
}

const runsOf = (image, y) => {
  const runs = []
  for (let x = 0; x < image.width; x++) {
    if (!isInk(image, x, y)) continue
    const last = runs.at(-1)
    if (last && x - last.right <= wordGap) last.right = x
    else runs.push({ left: x, right: x })
  }
  return runs
}

const touches = (block, run, y) =>
  y - block.bottom <= lineGap && run.left <= block.right && run.right >= block.left

const grow = (block, run, y) => {
  block.left = Math.min(block.left, run.left)
  block.right = Math.max(block.right, run.right)
  block.bottom = y
}

const isWord = ({ left, top, right, bottom }) => {
  const width = right - left + 1
  const height = bottom - top + 1
  return width >= smallestWidth && height >= smallestHeight && height <= tallest
}

export const blocksOf = (image) => {
  const blocks = []
  for (let y = 0; y < image.height; y++) {
    for (const run of runsOf(image, y)) {
      const block = blocks.findLast((one) => touches(one, run, y))
      if (block) grow(block, run, y)
      else blocks.push({ ...run, top: y, bottom: y })
    }
  }
  return blocks.filter(isWord)
}

const differenceAt = (swift, client, block, across, down) => {
  let sum = 0
  for (let y = block.top; y <= block.bottom; y++) {
    for (let x = block.left; x <= block.right; x++) {
      const inside =
        x + across >= 0 && x + across < client.width && y + down >= 0 && y + down < client.height
      const there = inside ? gray(client, x + across, y + down) : 0
      sum += Math.abs(gray(swift, x, y) - there)
    }
  }
  return sum
}

const nearest = (swift, client, block) => {
  let best = { across: 0, down: 0, difference: differenceAt(swift, client, block, 0, 0) }
  const unmoved = best.difference
  for (let down = -reach.down; down <= reach.down; down++) {
    for (let across = -reach.across; across <= reach.across; across++) {
      const difference = differenceAt(swift, client, block, across, down)
      if (difference < best.difference) best = { across, down, difference }
    }
  }
  return { ...best, unmoved }
}

export const movedBlocks = (swift, client) =>
  blocksOf(swift)
    .map((block) => ({ ...block, ...nearest(swift, client, block) }))
    .filter(({ across, down }) => across !== 0 || down !== 0)
    .filter(({ difference, unmoved }) => difference < unmoved * clearGain)

const words = (count, less, more) => {
  if (count === 0) return ""
  return `${Math.abs(count)} ${count < 0 ? less : more}`
}

export const describeMove = ({ left, top, right, bottom, across, down }) => {
  const size = `${right - left + 1}x${bottom - top + 1}`
  const way = [words(down, "higher", "lower"), words(across, "left", "right")].filter(Boolean)
  return `  ${`${left},${top}`.padEnd(10)} ${size.padEnd(8)} ${way.join(", ")}`
}
