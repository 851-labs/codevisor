import type { GmailApi } from "./gmail-api.js"
import type { GmailFiles } from "./gmail-files.js"

export interface ToolContext {
  api: GmailApi
  files: GmailFiles
}

export type ToolRunner = (
  args: Record<string, unknown>,
  context: ToolContext
) => Promise<Record<string, unknown>>
