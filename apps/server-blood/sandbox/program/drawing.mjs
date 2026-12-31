import {
  botMascotColors,
  botMascotEyewear,
  botMascotHats,
  botMascotLoops,
  defaultBotMascotConfig,
  FIGURE_VIEW_BOX,
  portraitViewBox,
  renderBotMascotLoopFrame,
  renderBotMascotSvg,
  riveValues
} from "../../../../packages/bot-mascot/src/index.ts"
import { sceneOf } from "./drawing/scene.mjs"

const NOTHING = "none"
const AUTO = "auto"
const NO_MAKEUP = { blush: false, freckles: false, lashes: false }

const known = (options, id) => options.find((option) => option.id === id)

const worn = (items, id, color) => {
  const item = known(items, id)
  if (item === undefined) return { id: NOTHING, color: AUTO }
  return { id: item.id, color: item.swatches.includes(color) ? color : AUTO }
}

const dressed = (look) => {
  const hat = worn(botMascotHats, look.hat, look.hatColor)
  const eyewear = worn(botMascotEyewear, look.eyewear, look.eyewearColor)
  return {
    color: known(botMascotColors, look.color)?.id ?? defaultBotMascotConfig.color,
    hat: hat.id,
    hatColor: hat.color,
    eyewear: eyewear.id,
    eyewearColor: eyewear.color,
    makeup: NO_MAKEUP
  }
}

const drawings = {
  still: ({ look, framing, size }) => {
    const config = dressed(look)
    const viewBox = framing === "figure" ? FIGURE_VIEW_BOX : portraitViewBox(config.hat)
    return sceneOf(renderBotMascotSvg({ ...config, viewBox, size }))
  },
  frame: ({ look, loop, at, size }) =>
    sceneOf(
      renderBotMascotLoopFrame({ ...dressed(look), loop, t: at, viewBox: FIGURE_VIEW_BOX, size })
    ),
  length: ({ loop }) => ({ seconds: botMascotLoops[loop].seconds }),
  rive: ({ look }) => ({ values: riveValues(dressed(look)) })
}

globalThis.desk = (post) => (text) => {
  const asked = JSON.parse(text)
  post(JSON.stringify(drawings[asked.kind](asked)))
}
