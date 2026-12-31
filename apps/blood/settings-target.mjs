import { builtInHarness } from "./built-in-harness.mjs"
import { validSetupTarget } from "./plugin-setup-cards.mjs"
import { validId } from "./records.mjs"

export function acceptsTarget(input, context, editable) {
  return (
    input.token === "" &&
    input.action === 0 &&
    input.confirmed === false &&
    Array.isArray(input.fields) &&
    input.fields.length === 0 &&
    Object.keys(input).length === 6 &&
    ((input.tab === "plugins" &&
      editable &&
      context.setupTargets === true &&
      validSetupTarget(input.setup, context.info?.id)) ||
      (input.tab === "harnesses" &&
        editable &&
        context.harnessTargets === true &&
        builtInHarness(input.harness)) ||
      ((input.tab === "branches" ||
        ((input.tab === "deleteProject" || input.tab === "projectLocations") && editable)) &&
        context.projectTargets === true &&
        validId(input.project)))
  )
}
