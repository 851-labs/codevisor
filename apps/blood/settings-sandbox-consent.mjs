import { record } from "./capability-fields.mjs"
import { identifier } from "./question-fields.mjs"
import { sandboxesPanel } from "./settings-sandboxes.mjs"

const statement = "Sandboxes run from Codevisor Cloud, which keeps your keys and sign-ins."
const statementVersion = 1
const maxUserIdLength = 256
const unconfirmed = "Couldn’t confirm sandbox consent. Reopen Sandboxes to check its status."

export async function sandboxConsentPanel(context, native) {
  const reload = () => sandboxConsentPanel(context, native)
  const consent = await readConsent(native)
  if (!consent || consent.agreed) return localSettings()
  if (consent.statementVersion !== statementVersion) return changedStatement(reload)

  const { userId } = consent
  const confirm = statement + " Enable sandboxes for your Codevisor Cloud account?"
  let used = false
  return {
    title: "Sandboxes",
    note: statement,
    actions: [{ title: "Continue", confirm, change: enable }]
  }

  async function enable() {
    if (used) throw new Error(unconfirmed)
    used = true

    const current = await readConsent(native)
    if (current?.userId !== userId) throw new Error(unconfirmed)
    if (current.statementVersion !== statementVersion) return changedStatement(reload)
    if (current.agreed) return localSettings()

    const result = await native("enableSandboxes", { userId, statementVersion }).catch(
      () => undefined
    )
    if (result?.status === 409) return changedStatement(reload)
    if (!confirmed(result, userId)) throw new Error(unconfirmed)

    const saved = await readConsent(native)
    if (!confirmed(saved, userId)) throw new Error(unconfirmed)
    return localSettings()
  }

  async function localSettings() {
    const page = await sandboxesPanel(context)
    const refresh = page.actions.find((action) => action.title === "Refresh")
    if (refresh) refresh.run = reload
    return page
  }
}

async function readConsent(native) {
  const result = await native("sandboxConsent", {}).catch(() => undefined)
  return validConsent(result) ? result : undefined
}

function validConsent(value) {
  return (
    record(value) &&
    Object.keys(value).length === 3 &&
    identifier(value.userId) &&
    value.userId.length <= maxUserIdLength &&
    !/[|\s]/u.test(value.userId) &&
    typeof value.agreed === "boolean" &&
    Number.isSafeInteger(value.statementVersion) &&
    value.statementVersion > 0
  )
}

function confirmed(value, userId) {
  return (
    validConsent(value) &&
    value.userId === userId &&
    value.statementVersion === statementVersion &&
    value.agreed
  )
}

function changedStatement(reload) {
  return {
    title: "Sandboxes",
    note: "The sandbox statement has changed. Update Codevisor to review it before continuing.",
    actions: [{ title: "Refresh", run: reload }]
  }
}
