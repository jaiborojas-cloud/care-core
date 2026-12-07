import type { CoverageStatus } from '../contracts/serviceRequest.js'
import type { CoverageConfig } from '../contracts/tenantConfig.js'

export interface CoverageEvaluation {
  status: CoverageStatus
  matchedArea?: string
  reason: string
}

function normalizeText(value: unknown): string {
  return String(value ?? '')
    .trim()
    .toLowerCase()
    .replace(/\s+/g, ' ')
}

/**
 * Deterministic coverage resolver implementing audit rule N9:
 * - ZIP present in configured area list -> `covered`
 * - City recognized in configured area list, but ZIP does not match -> `needs_manual_review`
 *   (never auto-reject ambiguous city/ZIP combinations)
 * - Neither matches -> `out_of_area`
 */
export function evaluateCoverage(
  coverage: CoverageConfig,
  input: { city?: unknown; zip?: unknown },
): CoverageEvaluation {
  if (coverage.type === 'none') {
    return { status: 'not_applicable', reason: 'Tenant has no geographic coverage restrictions' }
  }

  if (coverage.type === 'radius') {
    return {
      status: 'needs_manual_review',
      reason: `Radius coverage delegates geocoding to external tool "${coverage.geocoderTool}"`,
    }
  }

  const cityNorm = normalizeText(input.city)
  const zipNorm = normalizeText(input.zip)

  const zipMatch = zipNorm
    ? coverage.areas.find((area) => area.zips.some((z) => normalizeText(z) === zipNorm))
    : undefined

  const cityMatch = cityNorm
    ? coverage.areas.find((area) => normalizeText(area.name) === cityNorm)
    : undefined

  if (zipMatch) {
    return {
      status: 'covered',
      matchedArea: cityMatch ? cityMatch.name : zipMatch.name,
      reason: `ZIP ${zipNorm} is within configured service area`,
    }
  }

  if (cityMatch) {
    return {
      status: 'needs_manual_review',
      matchedArea: cityMatch.name,
      reason: `City "${cityMatch.name}" is recognized, but ZIP "${zipNorm || 'missing'}" did not match configured ZIP list (Rule N9)`,
    }
  }

  return {
    status: 'out_of_area',
    reason: `Neither city "${cityNorm || 'missing'}" nor ZIP "${zipNorm || 'missing'}" matched configured service areas`,
  }
}
