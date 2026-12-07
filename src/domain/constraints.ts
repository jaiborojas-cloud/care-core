import type { ConstraintRule, TenantConfig, WeekdayKey } from '../contracts/tenantConfig.js'

export interface ConstraintViolation {
  rule: ConstraintRule['rule']
  fields: string[]
  message: string
}

interface LocalDateParts {
  year: number
  month: number
  day: number
  hour: number
  minute: number
  weekday: WeekdayKey
}

const WEEKDAY_MAP: Record<string, WeekdayKey> = {
  Mon: 'mon',
  Tue: 'tue',
  Wed: 'wed',
  Thu: 'thu',
  Fri: 'fri',
  Sat: 'sat',
  Sun: 'sun',
}

function getLocalPartsInTimezone(date: Date, timeZone: string): LocalDateParts {
  const formatter = new Intl.DateTimeFormat('en-US', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    weekday: 'short',
    hour12: false,
  })
  const parts = formatter.formatToParts(date)
  const get = (type: string) => parts.find((p) => p.type === type)?.value ?? ''
  const rawHour = Number(get('hour'))
  return {
    year: Number(get('year')),
    month: Number(get('month')),
    day: Number(get('day')),
    hour: rawHour === 24 ? 0 : rawHour,
    minute: Number(get('minute')),
    weekday: WEEKDAY_MAP[get('weekday')] ?? 'mon',
  }
}

function toIsoDateString(p: Pick<LocalDateParts, 'year' | 'month' | 'day'>): string {
  return `${String(p.year).padStart(4, '0')}-${String(p.month).padStart(2, '0')}-${String(p.day).padStart(2, '0')}`
}

function parseMinutes(hhmm: string): number {
  const [h, m] = hhmm.split(':').map(Number)
  return (h ?? 0) * 60 + (m ?? 0)
}

/**
 * Converts a local wall-clock date/time in `timeZone` into a UTC Date.
 */
function zonedLocalToUtc(dateStr: string, timeStr: string, timeZone: string): Date | null {
  const dateMatch = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateStr)
  const timeMatch = /^([0-2]\d):([0-5]\d)$/.exec(timeStr)
  if (!dateMatch || !timeMatch) return null

  const year = Number(dateMatch[1])
  const month = Number(dateMatch[2])
  const day = Number(dateMatch[3])
  const hour = Number(timeMatch[1])
  const minute = Number(timeMatch[2])

  // Initial UTC guess, refined once by local offset difference (handles DST transitions).
  let guessMs = Date.UTC(year, month - 1, day, hour, minute, 0)
  for (let i = 0; i < 2; i++) {
    const observed = getLocalPartsInTimezone(new Date(guessMs), timeZone)
    const observedAsUtc = Date.UTC(
      observed.year,
      observed.month - 1,
      observed.day,
      observed.hour,
      observed.minute,
      0,
    )
    const desiredAsUtc = Date.UTC(year, month - 1, day, hour, minute, 0)
    const diff = desiredAsUtc - observedAsUtc
    if (diff === 0) break
    guessMs += diff
  }
  return new Date(guessMs)
}

function weekdayForIsoDate(dateStr: string, timeZone: string): WeekdayKey | null {
  const noonUtc = zonedLocalToUtc(dateStr, '12:00', timeZone)
  if (!noonUtc) return null
  return getLocalPartsInTimezone(noonUtc, timeZone).weekday
}

export function evaluateConstraints(
  tenant: TenantConfig,
  payload: Record<string, unknown>,
  now: Date = new Date(),
): ConstraintViolation[] {
  const violations: ConstraintViolation[] = []
  const tz = tenant.businessHours.timezone
  const nowLocal = getLocalPartsInTimezone(now, tz)
  const todayIso = toIsoDateString(nowLocal)

  for (const constraint of tenant.constraints) {
    if (constraint.rule === 'not_in_past') {
      const raw = payload[constraint.field]
      if (raw === undefined || raw === null || raw === '') {
        if (!constraint.optional) {
          violations.push({
            rule: constraint.rule,
            fields: [constraint.field],
            message: `Field "${constraint.field}" is required and cannot be in the past`,
          })
        }
        continue
      }
      const dateStr = String(raw).trim()
      if (!/^\d{4}-\d{2}-\d{2}$/.test(dateStr)) {
        violations.push({
          rule: constraint.rule,
          fields: [constraint.field],
          message: `Field "${constraint.field}" must be a valid YYYY-MM-DD date`,
        })
        continue
      }
      if (dateStr < todayIso) {
        violations.push({
          rule: constraint.rule,
          fields: [constraint.field],
          message: `Date "${dateStr}" cannot be in the past (${tz})`,
        })
      }
    } else if (constraint.rule === 'within_business_hours') {
      const [dateField, timeField] = constraint.fields
      const rawDate = payload[dateField]
      const rawTime = payload[timeField]
      if (!rawDate || !rawTime) {
        if (!constraint.optional) {
          violations.push({
            rule: constraint.rule,
            fields: [dateField, timeField],
            message: `Fields "${dateField}" and "${timeField}" are required to check business hours`,
          })
        }
        continue
      }
      const dateStr = String(rawDate).trim()
      const timeStr = String(rawTime).trim()

      if (tenant.businessHours.holidays.includes(dateStr)) {
        violations.push({
          rule: constraint.rule,
          fields: [dateField, timeField],
          message: `Business is closed on holiday "${dateStr}"`,
        })
        continue
      }

      const weekday = weekdayForIsoDate(dateStr, tz)
      if (!weekday) {
        violations.push({
          rule: constraint.rule,
          fields: [dateField, timeField],
          message: `Invalid date "${dateStr}"`,
        })
        continue
      }

      const ranges = tenant.businessHours.weekly[weekday]
      const targetMin = parseMinutes(timeStr)
      const isOpen = ranges.some(
        (r) => targetMin >= parseMinutes(r.start) && targetMin <= parseMinutes(r.end),
      )

      if (!isOpen) {
        violations.push({
          rule: constraint.rule,
          fields: [dateField, timeField],
          message: `Time "${timeStr}" on "${dateStr}" (${weekday}) is outside business hours (${tz})`,
        })
      }
    } else if (constraint.rule === 'min_lead_time') {
      let targetUtc: Date | null = null
      const fields = constraint.fields ? [...constraint.fields] : [constraint.field!]

      if (constraint.fields) {
        const [dateField, timeField] = constraint.fields
        const rawDate = payload[dateField]
        const rawTime = payload[timeField]
        if (!rawDate || !rawTime) {
          if (!constraint.optional) {
            violations.push({
              rule: constraint.rule,
              fields,
              message: `Fields "${dateField}" and "${timeField}" are required for lead time validation`,
            })
          }
          continue
        }
        targetUtc = zonedLocalToUtc(String(rawDate).trim(), String(rawTime).trim(), tz)
      } else if (constraint.field) {
        const rawDate = payload[constraint.field]
        if (!rawDate) {
          if (!constraint.optional) {
            violations.push({
              rule: constraint.rule,
              fields,
              message: `Field "${constraint.field}" is required for lead time validation`,
            })
          }
          continue
        }
        // Date-only lead time evaluated against start of business day (09:00 local) or 00:00 local.
        targetUtc = zonedLocalToUtc(String(rawDate).trim(), '09:00', tz)
      }

      if (!targetUtc) {
        violations.push({
          rule: constraint.rule,
          fields,
          message: 'Invalid date/time format for lead time validation',
        })
        continue
      }

      const minAllowedMs = now.getTime() + constraint.hours * 3_600_000
      if (targetUtc.getTime() < minAllowedMs) {
        violations.push({
          rule: constraint.rule,
          fields,
          message: `Requested date/time requires at least ${constraint.hours} hours advance notice`,
        })
      }
    }
  }

  return violations
}
