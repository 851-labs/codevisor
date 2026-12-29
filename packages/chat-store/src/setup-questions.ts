import { AUTOMATION_QUESTION_PREFIX, type QuestionPresentation } from "@codevisor/api"

import { jsonRecord, type JsonRecord } from "./event-payloads.js"

const setupPresentations: ReadonlySet<unknown> = new Set<QuestionPresentation>([
  "browserExtensionSetup",
  "browserExtensionWaiting",
  "browserExtensionUpdate",
  "computerUsePermissions"
])

const isSetupPresentation = (value: unknown): value is QuestionPresentation =>
  setupPresentations.has(value)

export const setupQuestionPresentation = (
  payload: JsonRecord | undefined
): QuestionPresentation | undefined => presentations(payload).find(isSetupPresentation)

export const isAgentQuestion = (payload: JsonRecord | undefined): boolean =>
  questionOwner(payload) === "agent"

export const isAutomationQuestion = (payload: JsonRecord | undefined): boolean =>
  questionOwner(payload) === "automation"

const questionOwner = (payload: JsonRecord | undefined): "automation" | "plugin" | "agent" => {
  const id = payload?.questionId
  if (typeof id === "string" && id.startsWith(AUTOMATION_QUESTION_PREFIX)) return "automation"
  const kinds = presentations(payload)
  if (kinds.some(isSetupPresentation) || kinds.includes("iosInstall")) return "automation"
  if (kinds.includes("pluginSetup")) return "plugin"
  return "agent"
}

const presentations = (payload: JsonRecord | undefined): ReadonlyArray<unknown> => {
  const questions = payload?.questions
  return (Array.isArray(questions) ? questions : []).map(
    (question) => jsonRecord(question)?.presentation
  )
}
