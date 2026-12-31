import { parseExpression } from "@babel/parser"

import { childNodes, evaluationLocals } from "./locals.mjs"

const constructorsWithEffects = new Set([
  "Audio",
  "BroadcastChannel",
  "EventSource",
  "Function",
  "Image",
  "Notification",
  "RTCPeerConnection",
  "SharedWorker",
  "WebSocket",
  "Worker",
  "XMLHttpRequest"
])
const changingMethods = new Set([
  "append",
  "appendChild",
  "before",
  "blur",
  "click",
  "close",
  "dispatchEvent",
  "focus",
  "insertAdjacentElement",
  "insertAdjacentHTML",
  "insertAdjacentText",
  "insertBefore",
  "open",
  "postMessage",
  "prepend",
  "remove",
  "removeAttribute",
  "removeChild",
  "replaceChildren",
  "replaceWith",
  "requestSubmit",
  "setAttribute",
  "submit",
  "write",
  "writeln"
])
const functionsWithEffects = new Set([
  "alert",
  "confirm",
  "print",
  "prompt",
  "pushState",
  "removeItem",
  "replaceState",
  "sendBeacon",
  "setItem"
])
const locationChanges = new Set(["assign", "reload", "replace"])
const readingMethods = new Set(["GET", "HEAD"])

export const checkReadOnly = (source) => {
  const expression = parsed(source)
  const locals = evaluationLocals(expression)
  const visit = (node) => {
    checkNode(node, locals)
    for (const child of childNodes(node)) visit(child)
  }
  visit(expression)
  if (expression.type !== "FunctionExpression" && expression.type !== "ArrowFunctionExpression")
    throw new Error("evaluate expects a function")
}

const parsed = (source) => {
  try {
    return parseExpression(source, { plugins: ["typescript"], allowAwaitOutsideFunction: true })
  } catch (cause) {
    throw new Error(`evaluate expects a JavaScript function: ${cause.message}`, { cause })
  }
}

const refusal = (what) =>
  new Error(`evaluate is read-only and rejects ${what}. Act on the page with locators instead.`)

const checkNode = (node, locals) => {
  if (node.type === "AssignmentExpression") checkTarget(node.left, locals)
  if (node.type === "UpdateExpression") checkTarget(node.argument, locals)
  if (node.type === "UnaryExpression" && node.operator === "delete") {
    if (!isOwnMember(node.argument, locals)) throw refusal("delete")
  }
  if (node.type === "NewExpression") checkConstructor(node)
  if (node.type === "CallExpression") checkCall(node, locals)
}

const checkTarget = (target, locals) => {
  if (assignedPlaces(target).every((place) => isOwnPlace(place, locals))) return
  throw refusal("changing anything but its own local variables")
}

const assignedPlaces = (target) => {
  if (!target) return []
  if (target.type === "AssignmentPattern") return assignedPlaces(target.left)
  if (target.type === "RestElement") return assignedPlaces(target.argument)
  if (target.type === "ObjectProperty") return assignedPlaces(target.value)
  if (target.type === "ArrayPattern") return target.elements.flatMap(assignedPlaces)
  if (target.type === "ObjectPattern") return target.properties.flatMap(assignedPlaces)
  return [target]
}

const isOwnPlace = (place, locals) => {
  if (place.type === "Identifier") return locals.declared.has(place.name)
  return isOwnMember(place, locals)
}

const isOwnMember = (target, locals) =>
  target?.type === "MemberExpression" &&
  target.object.type === "Identifier" &&
  locals.fresh.has(target.object.name)

const checkConstructor = (node) => {
  const name = calledName(node.callee)
  if (constructorsWithEffects.has(name)) throw refusal(`new ${name}()`)
}

const checkCall = (node, locals) => {
  const name = calledName(node.callee)
  if (name === undefined) return
  if (name === "fetch") return checkFetch(node)
  if (functionsWithEffects.has(name)) throw refusal(`${name}()`)
  if (locationChanges.has(name) && calledName(node.callee.object) === "location")
    throw refusal(`location.${name}()`)
  if (!changingMethods.has(name) || node.callee.type !== "MemberExpression") return
  if (!isOwnMember(node.callee, locals)) throw refusal(`${name}()`)
}

const calledName = (callee) => {
  if (callee?.type === "Identifier") return callee.name
  if (callee?.type !== "MemberExpression") return undefined
  return keyName(callee.property)
}

const keyName = (key) => {
  if (key.type === "Identifier") return key.name
  if (key.type === "StringLiteral") return key.value
  return undefined
}

const checkFetch = (node) => {
  const options = node.arguments[1]
  if (options === undefined) return
  if (options.type === "ObjectExpression" && options.properties.every(onlyReads)) return
  throw refusal("fetch() with a method or body")
}

const onlyReads = (property) => {
  if (property.type !== "ObjectProperty") return false
  const key = keyName(property.key) ?? "body"
  if (key === "body") return false
  if (key !== "method") return true
  const method = property.value
  return method.type === "StringLiteral" && readingMethods.has(method.value.toUpperCase())
}
