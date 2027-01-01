import { impressionOf } from "../source/impression.ts"
import type { Impression } from "../source/impression.ts"
import { drawn } from "../source/render.ts"
import { icons } from "../symbols/index.ts"

const MOST_INK = 62
const LEAST_INK_FOR_SIZE = 3.1
const DARKNESS = { from: 0.264, to: 0.337 }
const SMALL_SIGN = 9

const complaintsAbout = ({ ink, darkness, size }: Impression): string[] => [
  ...(darkness < DARKNESS.from ? ["pale"] : []),
  ...(darkness > DARKNESS.to ? ["dark"] : []),
  ...(size > SMALL_SIGN && ink / size < LEAST_INK_FOR_SIZE ? ["light"] : []),
  ...(ink > MOST_INK ? ["heavy"] : [])
]

const flagged = icons.flatMap((icon) => {
  const impression = impressionOf(drawn(icon, "outlined", "regular").map((l) => l.commands))
  const complaints = complaintsAbout(impression)
  const { ink, darkness } = impression
  return complaints.length > 0
    ? [`  ${icon.name}: ${complaints.join(", ")} (ink ${ink.toFixed(1)}, ${darkness.toFixed(3)})`]
    : []
})
console.log(`${flagged.length} of ${icons.length} icons are outside the band`)
console.log(flagged.join("\n"))
