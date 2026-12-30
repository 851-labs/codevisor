import { randomUUID } from "node:crypto"

import { catalogSkills, leadingSkill, projectSkills } from "./composer-skills.mjs"

export function openingSkills({ choice, scope, get, verify }) {
  const ticket = randomUUID()
  const route = "@opening-skills:" + ticket
  const projectId = choice.project
  let approved

  return {
    ticket,
    async load(id, current) {
      const failed = { route: id, ok: false }
      if (id !== route || !current()) return failed
      approved = undefined
      await verify()
      const extra = await projectSkills(get, { projectId }).catch(() => [])
      const skills = catalogSkills(scope.skills, extra, choice.harness)
      await verify()
      if (!current()) return failed
      approved = skills
      return { route, ok: true, skills: structuredClone(skills) }
    },
    needsTicket(text) {
      if (!text?.trimStart().startsWith("$")) return false
      return !!leadingSkill(text, approved ?? catalogSkills(scope.skills, [], choice.harness))
    },
    select(request) {
      if (
        request.skill_ticket !== ticket ||
        request.project !== projectId ||
        (request.workspace ?? "") !== choice.workspace ||
        request.harness !== choice.harness ||
        request.model !== choice.model
      )
        return undefined
      const skill = leadingSkill(request.text, approved)
      if (!skill) return undefined
      const native = leadingSkill(request.text, catalogSkills(scope.skills, [], choice.harness))
      return { skill, ticket, account: scope.account, projectId, local: !native }
    }
  }
}

function sameSkill(expected, actual) {
  if (
    !actual ||
    expected.name !== actual.name ||
    expected.invocation !== actual.invocation ||
    expected.source !== actual.source ||
    actual.command
  )
    throw new Error("The selected skill changed.")
}

export async function verifyOpeningSkill(get, choice, scope) {
  const { offer } = choice
  if (!offer) {
    const text = choice.prompt?.text
    if (
      text?.trimStart().startsWith("$") &&
      leadingSkill(text, catalogSkills(scope.skills, [], choice.harness))
    ) {
      throw new Error("Choose the skill again.")
    }
    return
  }
  if (offer.account !== scope.account) throw new Error("The active harness account changed.")
  const text = offer.skill.invocation
  const native = leadingSkill(text, catalogSkills(scope.skills, [], choice.harness))
  if (offer.local === !!native) throw new Error("The skill provider changed.")
  let extra = []
  if (offer.local) extra = await projectSkills(get, offer)
  sameSkill(offer.skill, leadingSkill(text, catalogSkills(scope.skills, extra, choice.harness)))
}

export async function verifyProjectSkill(lookup, offer) {
  if (!offer?.local) return
  const extra = await lookup({ projectId: offer.projectId })
  const prefix = offer.skill.invocation[0]
  const skills = catalogSkills({ invocationPrefix: prefix, skills: [] }, extra)
  sameSkill(offer.skill, leadingSkill(offer.skill.invocation, skills))
}

export function launchOffer(request, previous, select) {
  const ticket = request.skill_ticket
  if (ticket === undefined || ticket === "") return undefined
  if (typeof ticket !== "string") return undefined
  if (previous?.ticket === request.ticket && previous.offer?.ticket === ticket)
    return previous.offer
  return select?.(request)
}

export function renewOpeningTicket(entry) {
  if (!entry.openingOffer && !(entry.prepare && entry.input)) return
  entry.openingOffer = undefined
  entry.ticket = randomUUID()
  entry.input = undefined
}
