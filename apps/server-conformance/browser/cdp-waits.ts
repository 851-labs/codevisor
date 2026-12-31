const SETTLE_MS = 750

const soon = () => ({
  then: (resolve: () => void) => void setTimeout(resolve, SETTLE_MS)
})

export const emulateBrowserFocus = () => undefined

export const observeCdp = () => ({ event: soon, registered: soon })
