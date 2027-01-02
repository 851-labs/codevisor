export function runSteps(steps, perform, tree) {
  let pending = []
  for (const step of steps) {
    if (typeof step === "string") {
      pending.push(step)
      continue
    }
    if (pending.length) perform(...pending)
    const native = tree().includes("menu, waits for `pick N`")
    pending = native ? [`pick ${step.index}`] : [step.menu].flat().map((label) => `press ${label}`)
  }
  if (pending.length) perform(...pending)
}
