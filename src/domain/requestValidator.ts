import { Ajv2020 } from 'ajv/dist/2020.js'
import addFormats from 'ajv-formats'
import type { TenantConfig } from '../contracts/tenantConfig.js'
import { evaluateConstraints, type ConstraintViolation } from './constraints.js'

export interface ValidationIssue {
  source: 'schema' | 'constraint'
  path: string
  message: string
}

export interface RequestValidationResult {
  valid: boolean
  issues: ValidationIssue[]
}

const ajv = new Ajv2020({ allErrors: true, strict: false })
;(addFormats as unknown as (instance: Ajv2020) => void)(ajv)

export function validateServiceRequestPayload(
  tenant: TenantConfig,
  payload: Record<string, unknown>,
  now: Date = new Date(),
): RequestValidationResult {
  const issues: ValidationIssue[] = []

  const validate = ajv.compile(tenant.requestSchema)
  const schemaOk = validate(payload)
  if (!schemaOk && validate.errors) {
    for (const err of validate.errors) {
      issues.push({
        source: 'schema',
        path: err.instancePath || '/',
        message: err.message ?? 'Schema validation error',
      })
    }
  }

  const constraintViolations: ConstraintViolation[] = evaluateConstraints(tenant, payload, now)
  for (const v of constraintViolations) {
    issues.push({
      source: 'constraint',
      path: v.fields.join(','),
      message: v.message,
    })
  }

  return {
    valid: issues.length === 0,
    issues,
  }
}
