import type { BotMascotChoice, BotMascotColorChoice, BotMascotSwatch } from "@codevisor/api"
import {
  botMascotColorRotation,
  botMascotColors,
  botMascotEyewear,
  botMascotHats,
  botMascotSwatches,
  defaultBotMascotConfig,
  type ColorOption,
  type ItemOption
} from "@codevisor/bot-mascot"

export interface BotMascotChoices {
  readonly colors: ReadonlyArray<BotMascotColorChoice>
  readonly hats: ReadonlyArray<BotMascotChoice>
  readonly eyewear: ReadonlyArray<BotMascotChoice>
  readonly colorRotation: ReadonlyArray<string>
  readonly defaultColor: string
}

export const noItem: BotMascotChoice = { id: "none", title: "None" }

export const botMascotChoices = (): BotMascotChoices => ({
  colors: botMascotColors.map(colorChoice),
  hats: [noItem, ...botMascotHats.map(itemChoice)],
  eyewear: [noItem, ...botMascotEyewear.map(itemChoice)],
  colorRotation: botMascotColorRotation,
  defaultColor: defaultBotMascotConfig.color
})

const colorChoice = (color: ColorOption): BotMascotColorChoice => ({
  id: color.id,
  title: color.title,
  gradient: color.gradient.map(([, hex]) => hex),
  accent: color.accent
})

const itemChoice = (item: ItemOption<string>): BotMascotChoice => {
  if (item.swatches.length === 0) return { id: item.id, title: item.title }

  return {
    id: item.id,
    title: item.title,
    swatches: item.swatches.map(swatchChoice),
    hasAuto: item.hasAuto
  }
}

const swatchChoice = (id: string): BotMascotSwatch => ({
  id,
  title: id.charAt(0).toUpperCase() + id.slice(1),
  hex: botMascotSwatches.find((swatch) => swatch.id === id)!.hex
})
