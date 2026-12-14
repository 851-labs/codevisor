import { quote } from "./fake-imap-syntax-test-support.js"

export interface FakeMimePart {
  header: string
  body: string
  type: string
  subtype: string
  params: Array<[string, string]>
  disposition: { value: string; params: Array<[string, string]> } | undefined
  id: string | undefined
  encoding: string
  children: Array<FakeMimePart>
}

export const parseMime = (raw: string): FakeMimePart => {
  const { header, body } = splitHeader(raw)
  const headers = headerFields(header)
  const [type = "text", subtype = "plain"] = mediaType(headers.get("content-type"))
  const params = paramsOf(headers.get("content-type"))
  const disposition = headers.get("content-disposition")
  return {
    header,
    body,
    type,
    subtype,
    params,
    disposition:
      disposition === undefined
        ? undefined
        : { value: valueOf(disposition).toLowerCase(), params: paramsOf(disposition) },
    id: headers.get("content-id"),
    encoding: (headers.get("content-transfer-encoding") ?? "7bit").trim().toUpperCase(),
    children: childrenOf(type, subtype, params, body)
  }
}

export const bodyStructure = (part: FakeMimePart): string => {
  if (part.type === "multipart")
    return `(${part.children.map(bodyStructure).join("")} ${quote(part.subtype)} ${paramList(part.params)} ${dispositionOf(part)} NIL NIL)`

  const fields = [
    quote(part.type),
    quote(part.subtype),
    paramList(part.params),
    part.id === undefined ? "NIL" : quote(part.id),
    "NIL",
    quote(part.encoding),
    String(Buffer.byteLength(part.body))
  ]
  if (part.type === "message" && part.subtype === "rfc822")
    fields.push("NIL", bodyStructure(part.children[0]!), String(lineCount(part.body)))
  if (part.type === "text") fields.push(String(lineCount(part.body)))
  fields.push("NIL", dispositionOf(part), "NIL", "NIL")
  return `(${fields.join(" ")})`
}

export const section = (root: FakeMimePart, name: string): string | undefined => {
  const upper = name.toUpperCase()
  if (upper === "") return undefined
  if (upper === "HEADER") return `${root.header}\r\n\r\n`
  if (upper === "TEXT") return root.body

  const mime = upper.endsWith(".MIME")
  const part = partAt(root, (mime ? upper.slice(0, -5) : upper).split(".").map(Number))
  if (part === undefined) return ""

  return mime ? `${part.header}\r\n\r\n` : part.body
}

const partAt = (root: FakeMimePart, path: Array<number>): FakeMimePart | undefined => {
  if (root.type !== "multipart") return path.join(".") === "1" ? root : undefined

  return path.reduce<FakeMimePart | undefined>((part, index) => part?.children[index - 1], root)
}

const splitHeader = (raw: string): { header: string; body: string } => {
  if (raw.startsWith("\r\n")) return { header: "", body: raw.slice(2) }

  const end = raw.indexOf("\r\n\r\n")
  if (end === -1) return { header: raw, body: "" }

  return { header: raw.slice(0, end), body: raw.slice(end + 4) }
}

const headerFields = (header: string): Map<string, string> =>
  new Map(
    header
      .replace(/\r\n[ \t]+/g, " ")
      .split("\r\n")
      .filter((line) => line.includes(":"))
      .map((line): [string, string] => [
        line.slice(0, line.indexOf(":")).trim().toLowerCase(),
        line.slice(line.indexOf(":") + 1).trim()
      ])
  )

const mediaType = (value: string | undefined): Array<string> =>
  valueOf(value ?? "text/plain")
    .toLowerCase()
    .split("/")

const valueOf = (header: string): string => header.split(";")[0]!.trim()

const paramsOf = (header: string | undefined): Array<[string, string]> =>
  (header?.match(/;\s*[^=;\s]+\s*=\s*(?:"(?:[^"\\]|\\.)*"|[^;]*)/g) ?? []).map((param) => {
    const [key, ...value] = param.replace(/^;\s*/, "").split("=")
    return [
      key!.trim().toLowerCase(),
      value.join("=").trim().replace(/^"|"$/g, "").replace(/\\(.)/g, "$1")
    ]
  })

const childrenOf = (
  type: string,
  subtype: string,
  params: Array<[string, string]>,
  body: string
): Array<FakeMimePart> => {
  if (type === "message" && subtype === "rfc822") return [parseMime(body)]
  if (type !== "multipart") return []

  const boundary = params.find(([key]) => key === "boundary")?.[1] ?? ""
  const chunks = `\r\n${body}`.split(`\r\n--${boundary}`).slice(1)
  const closing = chunks.findIndex((chunk) => chunk.startsWith("--"))
  return chunks
    .slice(0, closing === -1 ? undefined : closing)
    .map((chunk) => parseMime(chunk.slice(chunk.indexOf("\r\n") + 2)))
}

const paramList = (params: Array<[string, string]>): string => {
  if (params.length === 0) return "NIL"

  return `(${params.map(([key, value]) => `${quote(key)} ${quote(value)}`).join(" ")})`
}

const dispositionOf = (part: FakeMimePart): string => {
  if (part.disposition === undefined) return "NIL"

  return `(${quote(part.disposition.value)} ${paramList(part.disposition.params)})`
}

const lineCount = (body: string): number => body.split("\r\n").length
