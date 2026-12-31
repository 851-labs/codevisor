const literals = new Set([
  "ObjectExpression",
  "ArrayExpression",
  "StringLiteral",
  "NumericLiteral",
  "BooleanLiteral",
  "NullLiteral",
  "BigIntLiteral",
  "RegExpLiteral",
  "TemplateLiteral",
  "NewExpression"
])
const functions = new Set(["FunctionExpression", "ArrowFunctionExpression", "FunctionDeclaration"])
const positions = new Set(["loc", "start", "end"])

export const childNodes = (node) =>
  Object.entries(node)
    .filter(([key]) => !positions.has(key))
    .flatMap(([, value]) => value)
    .filter((value) => value !== null && typeof value === "object")

export const evaluationLocals = (root) => {
  const declared = new Set()
  const candidates = new Set()
  const reused = new Set()

  const visit = (node) => {
    for (const name of declaredNames(node)) declared.add(name)
    for (const name of freshNames(node)) candidates.add(name)
    for (const name of reusedNames(node)) reused.add(name)
    for (const child of childNodes(node)) visit(child)
  }
  visit(root)
  return { declared, fresh: new Set([...candidates].filter((name) => !reused.has(name))) }
}

const declaredNames = (node) => {
  if (node.type === "VariableDeclarator") return boundNames(node.id)
  if (node.type === "CatchClause") return boundNames(node.param)
  if (functions.has(node.type)) return [node.id, ...node.params].flatMap(boundNames)
  return []
}

const isFresh = (value) => !value || literals.has(value.type)

const freshNames = (node) => {
  if (node.type !== "VariableDeclarator" || node.id.type !== "Identifier") return []
  return isFresh(node.init) ? [node.id.name] : []
}

const reusedNames = (node) => {
  if (node.type === "ForOfStatement" || node.type === "ForInStatement") return loopNames(node.left)
  if (node.type !== "AssignmentExpression" || node.left.type !== "Identifier") return []
  return isFresh(node.right) ? [] : [node.left.name]
}

const loopNames = (left) => {
  if (left.type !== "VariableDeclaration") return boundNames(left)
  return left.declarations.flatMap((declarator) => boundNames(declarator.id))
}

const boundNames = (pattern) => {
  if (!pattern) return []
  if (pattern.type === "Identifier") return [pattern.name]
  if (pattern.type === "AssignmentPattern") return boundNames(pattern.left)
  if (pattern.type === "RestElement") return boundNames(pattern.argument)
  if (pattern.type === "ObjectProperty") return boundNames(pattern.value)
  if (pattern.type === "ArrayPattern") return pattern.elements.flatMap(boundNames)
  if (pattern.type === "ObjectPattern") return pattern.properties.flatMap(boundNames)
  return []
}
