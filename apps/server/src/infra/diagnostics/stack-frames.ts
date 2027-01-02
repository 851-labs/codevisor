export interface StackFrame {
  readonly function?: string
  readonly filename: string
  readonly lineno?: number
  readonly colno?: number
  readonly in_app: boolean
}

export const parseStackFrames = (cause: Error): ReadonlyArray<StackFrame> =>
  linesAfterMessage(cause)
    .map(parseLine)
    .filter((frame) => frame !== undefined)
    .toReversed()

const linesAfterMessage = ({ message, stack = "" }: Error): ReadonlyArray<string> => {
  const start = stack.indexOf(message)
  return stack
    .slice(start === -1 ? 0 : start + message.length)
    .split("\n")
    .slice(1)
}

const framePattern = /^ {4}at (?:(.+?) (?:\[as [^\]]*\] )?\()?([^()]+?)(?::(\d+))?(?::(\d+))?\)?$/
const functionName = /^(?:async |new )*[\w$.<>#]{1,100}$/

const parseLine = (line: string): StackFrame | undefined => {
  const match = framePattern.exec(line)
  if (match === null) return undefined

  const [, name, location, lineNumber, columnNumber] = match
  const filename = ownFile(location!)
  if (filename === undefined) return undefined
  return {
    ...(name === undefined || !functionName.test(name) ? {} : { function: name }),
    filename,
    ...(lineNumber === undefined ? {} : { lineno: Number(lineNumber) }),
    ...(columnNumber === undefined ? {} : { colno: Number(columnNumber) }),
    in_app: isInApp(filename)
  }
}

const installRootOf = (moduleUrl: string): string => {
  const path = pathOf(moduleUrl)
  const server = path.lastIndexOf("/apps/server/")
  if (server !== -1) return path.slice(0, server + 1)
  return path.slice(0, path.lastIndexOf("/") + 1).replace(/\/modules\/$/, "/")
}

const pathOf = (location: string): string =>
  location.replace(/^file:\/\//, "").replaceAll("\\", "/")

const installRoot = installRootOf(import.meta.url)

const ownFile = (location: string): string | undefined => {
  if (/^node:[a-z_/]+$/.test(location)) return location
  const path = pathOf(location)
  return path.startsWith(installRoot) ? path.slice(installRoot.length) : undefined
}

const isInApp = (filename: string): boolean => {
  if (filename.startsWith("node:")) return false
  return !filename.startsWith("node_modules/") || filename.startsWith("node_modules/@codevisor/")
}
