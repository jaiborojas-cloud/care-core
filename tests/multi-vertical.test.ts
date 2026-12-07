import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import test from 'node:test'
import {
  canTransitionState,
  evaluateCoverage,
  tenantConfigSchema,
  validateServiceRequestPayload,
  type TenantConfig,
} from '../src/index.js'

function loadTenant(relativePath: string): TenantConfig {
  const fullPath = resolve(process.cwd(), relativePath)
  const raw = JSON.parse(readFileSync(fullPath, 'utf8'))
  return tenantConfigSchema.parse(raw)
}

test('all 3 vertical tenant configs conform to the generic Core schema', () => {
  const pinks = loadTenant('tenants/pinkscleaning.json')
  const bistro = loadTenant('tenants/examples/bistro-demo.json')
  const dulce = loadTenant('tenants/examples/dulce-taller.json')

  assert.equal(pinks.folioPrefix, 'PC')
  assert.equal(pinks.ai.enabled, false)
  assert.equal(bistro.folioPrefix, 'RES')
  assert.equal(dulce.folioPrefix, 'PED')
})

test('SSRF guard rejects externalTool whose endpoint host is not in allowedDomains', () => {
  const raw = JSON.parse(
    readFileSync(resolve(process.cwd(), 'tenants/examples/bistro-demo.json'), 'utf8'),
  )
  raw.externalTools[0].endpoint = 'https://169.254.169.254/metadata'
  assert.throws(() => tenantConfigSchema.parse(raw), /allowedDomains/)
})

test("Pink's Cleaning: validates quote payload, constraints, N9 coverage rules, and workflow", () => {
  const pinks = loadTenant('tenants/pinkscleaning.json')
  // Fixed reference clock: Monday 2026-12-07 10:00 America/Chicago (16:00Z)
  const now = new Date('2026-12-07T16:00:00Z')

  const validRes = validateServiceRequestPayload(
    pinks,
    {
      name: 'Taylor Smith',
      phone: '847-555-0123',
      service: 'Deep cleaning',
      property: 'House',
      city: 'Gurnee',
      zip: '60031',
      preferredDate: '2026-12-10',
    },
    now,
  )
  assert.equal(validRes.valid, true)

  const pastDateRes = validateServiceRequestPayload(
    pinks,
    {
      name: 'Taylor Smith',
      phone: '847-555-0123',
      service: 'Deep cleaning',
      city: 'Gurnee',
      zip: '60031',
      preferredDate: '2026-12-01',
    },
    now,
  )
  assert.equal(pastDateRes.valid, false)
  assert.ok(pastDateRes.issues.some((i) => i.source === 'constraint' && i.path === 'preferredDate'))

  // Rule N9 coverage checks
  assert.equal(evaluateCoverage(pinks.coverage, { city: 'Gurnee', zip: '60031' }).status, 'covered')
  assert.equal(
    evaluateCoverage(pinks.coverage, { city: 'Round Lake', zip: '60099' }).status,
    'needs_manual_review',
  )
  assert.equal(
    evaluateCoverage(pinks.coverage, { city: 'Chicago', zip: '60601' }).status,
    'out_of_area',
  )

  // Workflow transitions
  assert.equal(canTransitionState(pinks.workflow, 'nueva', 'cotizada'), true)
  assert.equal(canTransitionState(pinks.workflow, 'nueva', 'confirmada'), false)
})

test('Bistro Demo (Restaurant): enforces business hours, holidays, and 2h lead time without Core changes', () => {
  const bistro = loadTenant('tenants/examples/bistro-demo.json')
  // Tuesday 2026-12-08 14:00 America/Mexico_City (20:00Z)
  const now = new Date('2026-12-08T20:00:00Z')

  assert.equal(evaluateCoverage(bistro.coverage, {}).status, 'not_applicable')

  // Valid reservation same evening at 19:00 (> 2h lead time, within Tue 13:00-22:00)
  const okRes = validateServiceRequestPayload(
    bistro,
    {
      guestName: 'Ana Pérez',
      phone: '5512345678',
      partySize: 4,
      date: '2026-12-08',
      time: '19:00',
    },
    now,
  )
  assert.equal(okRes.valid, true)

  // Too soon (15:00 is only 1h ahead; min_lead_time is 2h)
  const tooSoon = validateServiceRequestPayload(
    bistro,
    {
      guestName: 'Ana Pérez',
      phone: '5512345678',
      partySize: 4,
      date: '2026-12-08',
      time: '15:00',
    },
    now,
  )
  assert.equal(tooSoon.valid, false)
  assert.ok(tooSoon.issues.some((i) => i.message.includes('2 hours')))

  // Closed on Monday (2026-12-14)
  const closedMon = validateServiceRequestPayload(
    bistro,
    {
      guestName: 'Ana Pérez',
      phone: '5512345678',
      partySize: 2,
      date: '2026-12-14',
      time: '19:00',
    },
    now,
  )
  assert.equal(closedMon.valid, false)
  assert.ok(closedMon.issues.some((i) => i.message.includes('outside business hours')))

  // Closed on holiday (2026-12-25)
  const holiday = validateServiceRequestPayload(
    bistro,
    {
      guestName: 'Ana Pérez',
      phone: '5512345678',
      partySize: 2,
      date: '2026-12-25',
      time: '19:00',
    },
    now,
  )
  assert.equal(holiday.valid, false)
  assert.ok(holiday.issues.some((i) => i.message.includes('holiday')))
})

test('Dulce Taller (Bakery): enforces JSON Schema if/then delivery address and 48h lead time', () => {
  const dulce = loadTenant('tenants/examples/dulce-taller.json')
  // Monday 2026-12-07 10:00 America/Mexico_City (16:00Z)
  const now = new Date('2026-12-07T16:00:00Z')

  // Pickup order 3 days ahead -> valid without deliveryNeighborhoodOrZip
  const pickupOk = validateServiceRequestPayload(
    dulce,
    {
      customerName: 'Luis Gómez',
      phone: '5598765432',
      cakeType: 'Pastel personalizado',
      servings: 20,
      deliveryDate: '2026-12-10',
      fulfillment: 'Recoger en tienda',
    },
    now,
  )
  assert.equal(pickupOk.valid, true)

  // Delivery order missing deliveryNeighborhoodOrZip -> fails JSON Schema if/then
  const deliveryMissingAddr = validateServiceRequestPayload(
    dulce,
    {
      customerName: 'Luis Gómez',
      phone: '5598765432',
      cakeType: 'Pastel personalizado',
      servings: 20,
      deliveryDate: '2026-12-10',
      fulfillment: 'Envío a domicilio',
    },
    now,
  )
  assert.equal(deliveryMissingAddr.valid, false)
  assert.ok(deliveryMissingAddr.issues.some((i) => i.source === 'schema'))

  // Delivery order only 24h away -> fails 48h min_lead_time
  const tooSoon = validateServiceRequestPayload(
    dulce,
    {
      customerName: 'Luis Gómez',
      phone: '5598765432',
      cakeType: 'Pastel personalizado',
      servings: 20,
      deliveryDate: '2026-12-08',
      fulfillment: 'Envío a domicilio',
      deliveryNeighborhoodOrZip: 'Roma Norte 06700',
    },
    now,
  )
  assert.equal(tooSoon.valid, false)
  assert.ok(tooSoon.issues.some((i) => i.message.includes('48 hours')))
})
