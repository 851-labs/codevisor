export const startStep = async <T>(
  machineName: () => string,
  step: string,
  work: () => Promise<T>
): Promise<T> => {
  const started = performance.now()
  try {
    return await work()
  } finally {
    const elapsed = performance.now() - started
    if (elapsed > 2000) {
      const name = machineName()
      console.error(
        `${new Date().toISOString()} [${name}] agents.start: ${step} took ${Math.round(elapsed)} ms`
      )
    }
  }
}
