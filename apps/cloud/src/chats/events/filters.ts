import type { PluginEventRecord } from "@codevisor/api"
import { compileEventFilter } from "@codevisor/plugins/events"

import { SandboxFailure } from "../../sandboxes/errors.js"

export const eventFilter = (expression: string | undefined, schema: unknown) => {
  const compiled = compileEventFilter(expression, schema)
  if (!compiled.ok) throw new SandboxFailure(400, "Invalid filter: " + compiled.error)
  const matches = (event: PluginEventRecord) =>
    compiled.filter.matches(event.data, {
      eventId: event.sourceEventId,
      name: event.event,
      timestamp: event.occurredAt,
      ...(event.accountId && { account: { id: event.accountId } })
    })
  return { matches, explained: compiled.explained }
}
