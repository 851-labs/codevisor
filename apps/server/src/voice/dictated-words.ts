export interface DictatedWords {
  readonly settled: string
  readonly unsure: string
}

export interface DictationTranscript {
  readonly heard: (itemId: string, more: string) => void
  readonly settle: (itemId: string, text?: string) => void
  readonly words: () => DictatedWords
  readonly settledItems: () => number
}

interface Item {
  readonly id: string
  text: string
  state: "unsure" | "settled"
}

export const makeDictationTranscript = (): DictationTranscript => {
  const items: Array<Item> = []

  const itemWith = (id: string): Item => {
    const known = items.find((item) => item.id === id)
    if (known !== undefined) return known

    const item: Item = { id, text: "", state: "unsure" }
    items.push(item)
    return item
  }

  return {
    heard: (itemId, more) => {
      const item = itemWith(itemId)
      if (item.state === "unsure") item.text += more
    },
    settle: (itemId, text) => {
      const item = itemWith(itemId)
      item.text = text ?? item.text
      item.state = "settled"
    },
    words: () => {
      const open = items.findIndex((item) => item.state === "unsure")
      const from = open === -1 ? items.length : open
      const settled = joined(items.slice(0, from))
      const rest = joined(items.slice(from))
      if (settled.length === 0 || rest.length === 0) return { settled, unsure: rest }
      return { settled, unsure: ` ${rest}` }
    },
    settledItems: () => items.filter((item) => item.state === "settled").length
  }
}

const joined = (items: ReadonlyArray<Item>): string =>
  items
    .map((item) => item.text.trim())
    .filter((text) => text.length > 0)
    .join(" ")
