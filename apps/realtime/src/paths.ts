export const REALTIME_PATHS: ReadonlyArray<string> = [
  "/connect",
  "/i/*",
  "/hooks/*",
  "/push/*",
  "/api/relay/authorize",
  "/internal/*"
]

export const isRealtimePath = (pathname: string): boolean =>
  REALTIME_PATHS.some((pattern) => matches(pattern, pathname))

const matches = (pattern: string, pathname: string): boolean => {
  if (!pattern.endsWith("/*")) return pathname === pattern

  return pathname.startsWith(pattern.slice(0, -1))
}
