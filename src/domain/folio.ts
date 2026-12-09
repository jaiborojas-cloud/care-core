import { randomBytes } from 'node:crypto'
import type { CoverageStatus } from '../contracts/serviceRequest.js'
import type { TenantConfig } from '../contracts/tenantConfig.js'

const HEADER_BY_LOCALE: Record<string, { title: string; folio: string; coverage: string; fields: string; disclaimer: string }> = {
  es: {
    title: 'Nueva solicitud recibida',
    folio: 'Folio',
    coverage: 'Cobertura',
    fields: 'Datos capturados (valores originales intactos)',
    disclaimer: 'Esta es una solicitud registrada, no una cita ni presupuesto confirmado.',
  },
  en: {
    title: 'New service request received',
    folio: 'Reference',
    coverage: 'Coverage',
    fields: 'Submitted details (original values preserved)',
    disclaimer: 'This is a service request, not a confirmed appointment or final quote.',
  },
}

const COVERAGE_LABEL_BY_LOCALE: Record<string, Record<CoverageStatus, string>> = {
  es: {
    covered: 'Dentro de cobertura',
    out_of_area: 'Fuera de área configurada',
    needs_manual_review: 'Requiere revisión manual',
    not_applicable: 'No aplica',
  },
  en: {
    covered: 'Within service area',
    out_of_area: 'Outside configured area',
    needs_manual_review: 'Needs manual review',
    not_applicable: 'Not applicable',
  },
}

function getDateStampInTimezone(now: Date, timeZone: string): string {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(now)
  const get = (type: string) => parts.find((p) => p.type === type)?.value ?? '00'
  return `${get('year')}${get('month')}${get('day')}`
}

export function generateFolio(tenant: TenantConfig, now: Date = new Date()): string {
  const dateStamp = getDateStampInTimezone(now, tenant.businessHours.timezone)
  const suffix = randomBytes(2).toString('hex').toUpperCase()
  return `${tenant.folioPrefix}-${dateStamp}-${suffix}`
}

/**
 * Deterministic template summary (Rule N4 — no LLM translation in Phase 0.5).
 * Translates structural labels to `tenant.operatorLanguage` while preserving
 * all customer-provided numbers, dates, ZIP codes, and free text intact.
 */
export function buildOperatorSummary(
  tenant: TenantConfig,
  payload: Record<string, unknown>,
  folio: string,
  coverageStatus: CoverageStatus,
): string {
  const langPrefix = tenant.operatorLanguage.toLowerCase().startsWith('es') ? 'es' : 'en'
  const labels = HEADER_BY_LOCALE[langPrefix]!
  const covLabel = COVERAGE_LABEL_BY_LOCALE[langPrefix]![coverageStatus]

  const fieldLines = Object.entries(payload)
    .filter(([, value]) => value !== undefined && value !== null && value !== '')
    .map(([key, value]) => {
      const rendered = Array.isArray(value) ? value.join(', ') : String(value)
      return `- ${key}: ${rendered}`
    })

  return [
    `${labels.title} (${tenant.slug})`,
    `${labels.folio}: ${folio}`,
    `${labels.coverage}: ${covLabel}`,
    `${labels.fields}:`,
    ...fieldLines,
  ].join('\n')
}

export function getPublicDisclaimer(locale: string): string {
  const langPrefix = locale.toLowerCase().startsWith('es') ? 'es' : 'en'
  return HEADER_BY_LOCALE[langPrefix]!.disclaimer
}
