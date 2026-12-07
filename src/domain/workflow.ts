import type { TenantConfig } from '../contracts/tenantConfig.js'

export function canTransitionState(
  workflow: TenantConfig['workflow'],
  currentState: string,
  nextState: string,
): boolean {
  const allowed = workflow.transitions[currentState]
  if (!allowed) return false
  return allowed.includes(nextState)
}

export function assertValidTransition(
  workflow: TenantConfig['workflow'],
  currentState: string,
  nextState: string,
): void {
  if (!canTransitionState(workflow, currentState, nextState)) {
    throw new Error(
      `Invalid workflow transition from "${currentState}" to "${nextState}"`,
    )
  }
}
