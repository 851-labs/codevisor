import { parse } from "@babel/parser"
import { transform } from "sucrase"

const RESERVED = new Set(["computer", "browser", "machines", "globalThis"])

export const persistentCell = (code) => {
  const source = transform(code, { transforms: ["typescript"], disableESTransforms: true }).code
  const nodes = parse(source, { sourceType: "script", allowAwaitOutsideFunction: true }).program
    .body
  const last = nodes.length - 1
  return nodes.map((node, index) => renderedNode(source, node, index === last)).join("\n")
}

const renderedNode = (source, node, isLast) => {
  if (node.type === "VariableDeclaration") {
    return node.declarations
      .map((declaration) => renderedDeclaration(source, declaration))
      .join("\n")
  }
  if (isNamedDeclaration(node)) return `${kept(node.id.name)} = ${sliceOf(source, node)};`
  if (isLast && node.type === "ExpressionStatement") {
    return `return (${sliceOf(source, node.expression)});`
  }
  return sliceOf(source, node)
}

const isNamedDeclaration = (node) =>
  (node.type === "FunctionDeclaration" || node.type === "ClassDeclaration") && Boolean(node.id)

const renderedDeclaration = (source, declaration) => {
  const names = bindingNames(declaration.id)
  const initialize = names.map((name) => `${kept(name)} ??= undefined;`).join("\n")
  if (declaration.init === null || declaration.init === undefined) return initialize
  return `${initialize}\n(${sliceOf(source, declaration.id)} = ${sliceOf(source, declaration.init)});`
}

const bindingNames = (node) => {
  if (!node) return []
  if (node.type === "Identifier") return [String(node.name)]
  if (node.type === "RestElement") return bindingNames(node.argument)
  if (node.type === "AssignmentPattern") return bindingNames(node.left)
  if (node.type === "ArrayPattern") return node.elements.flatMap(bindingNames)
  if (node.type === "ObjectPattern") {
    return node.properties.flatMap((property) =>
      bindingNames(property.type === "RestElement" ? property.argument : property.value)
    )
  }
  throw new Error("Unsupported REPL binding pattern")
}

const kept = (name) => {
  if (RESERVED.has(name) || name.startsWith("__codevisor")) {
    throw new Error(`Reserved REPL binding: ${name}`)
  }
  return `globalThis[${JSON.stringify(name)}]`
}

const sliceOf = (source, node) => source.slice(node.start ?? 0, node.end ?? source.length)
