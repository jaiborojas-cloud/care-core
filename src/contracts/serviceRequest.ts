import { z } from 'zod'

export const createServiceRequestInputSchema = z.object({
  channel: z.enum(['web_form', 'web_widget', 'sms', 'whatsapp']),
  customerLocale: z.string().min(2).max(16),
  challengeToken: z.string().min(1).optional(),
  payload: z.record(z.string(), z.unknown()),
})

export type CreateServiceRequestInput = z.infer<typeof createServiceRequestInputSchema>

export type CoverageStatus = 'covered' | 'out_of_area' | 'needs_manual_review' | 'not_applicable'

export interface ServiceRequestRecord {
  id: string
  tenantId: string
  conversationId: string | null
  channel: CreateServiceRequestInput['channel']
  folio: string
  idempotencyKey: string
  status: string
  coverageStatus: CoverageStatus
  payload: Record<string, unknown>
  customerLocale: string
  operatorSummary: string
  operatorSummaryLocale: string
  suggestedReply: string | null
  suggestedReplyLocale: string | null
  createdAt: string
  updatedAt: string
  ttlSeconds: number
}

export interface OutboxEventRecord {
  id: string
  tenantId: string
  eventType: 'service_request.created' | 'handoff.requested'
  payload: Record<string, unknown>
  status: 'pending' | 'processing' | 'sent' | 'failed'
  retryCount: number
  lastError: string | null
  createdAt: string
}
