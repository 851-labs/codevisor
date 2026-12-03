import { readFile } from "node:fs/promises"

import { FileError } from "./file-error.js"

export interface TextWindow {
  readonly path: string
  readonly content: string
  readonly startLine: number
  readonly endLine: number
  readonly totalLines: number
}

export const readTextWindow = async (
  path: string,
  offset: number,
  limit: number
): Promise<TextWindow> => {
  const bytes = await readFile(path)
  if (bytes.includes(0)) throw new FileError(`${path} is a binary file`, "binary_file")
  const lines = bytes.toString("utf8").split("\n")
  if (lines.at(-1) === "") lines.pop()
  const start = Math.min(offset, lines.length + 1)
  const slice = lines.slice(start - 1, start - 1 + limit)
  const content = slice.map((line, index) => `${start + index}\t${line}`).join("\n")
  return {
    path,
    content,
    startLine: start,
    endLine: start + slice.length - 1,
    totalLines: lines.length
  }
}
