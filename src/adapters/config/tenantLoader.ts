import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { tenantConfigSchema, type TenantConfig } from '../../contracts/tenantConfig.js'

export interface LoadedTenants {
  bySlug: Map<string, TenantConfig>
  byPublicKey: Map<string, TenantConfig>
}

/**
 * Loads validated TenantConfig JSON files from `tenantsDir` and maps
 * public widget/form keys from `publicKeysJson` (e.g. `{"pk_live_...":"pinkscleaning"}`).
 */
export function loadTenantsFromDirectory(
  tenantsDir: string,
  publicKeysJson?: string,
): LoadedTenants {
  const bySlug = new Map<string, TenantConfig>()
  const entries = readdirSync(tenantsDir, { withFileTypes: true })

  for (const entry of entries) {
    if (!entry.isFile() || !entry.name.endsWith('.json')) continue
    const raw = JSON.parse(readFileSync(join(tenantsDir, entry.name), 'utf8'))
    const parsed = tenantConfigSchema.parse(raw)
    if (parsed.status === 'active') {
      bySlug.set(parsed.slug, parsed)
    }
  }

  const byPublicKey = new Map<string, TenantConfig>()
  if (publicKeysJson && publicKeysJson.trim()) {
    const keyMap = JSON.parse(publicKeysJson) as Record<string, string>
    for (const [publicKey, slug] of Object.entries(keyMap)) {
      const tenant = bySlug.get(slug)
      if (tenant) {
        byPublicKey.set(publicKey, tenant)
      }
    }
  }

  return { bySlug, byPublicKey }
}
