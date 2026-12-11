export * from "./entries.js"
export * from "./blob-store.js"
export * from "./tree-hash.js"

export const freeSyncKey = (base: string, taken: (candidate: string) => boolean): string => {
  let suffix = 2
  while (taken(`${base}-${suffix}`)) suffix += 1
  return `${base}-${suffix}`
}
