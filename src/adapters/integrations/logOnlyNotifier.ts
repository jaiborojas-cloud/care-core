import type { OutboxEventRecord } from '../../contracts/serviceRequest.js'
import type { TenantConfig } from '../../contracts/tenantConfig.js'
import type { NotificationPort } from '../../ports/integrations.js'

/**
 * PoC notification adapter (email intentionally omitted while DNS/Cloudflare
 * migration is pending). Logs only redacted operational metadata — never PII.
 */
export class LogOnlyNotifier implements NotificationPort {
  constructor(
    private readonly log: (entry: Record<string, unknown>) => void = (entry) =>
      console.info(JSON.stringify(entry)),
  ) {}

  async dispatch(tenant: TenantConfig, event: OutboxEventRecord): Promise<void> {
    this.log({
      level: 'info',
      msg: 'outbox_event_logged_poc',
      tenantId: tenant.tenantId,
      tenantSlug: tenant.slug,
      notificationMode: tenant.notifications.mode,
      eventId: event.id,
      eventType: event.eventType,
      requestId: event.payload['requestId'],
      folio: event.payload['folio'],
      coverageStatus: event.payload['coverageStatus'],
      createdAt: event.createdAt,
    })
  }
}
