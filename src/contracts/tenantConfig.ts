import { z } from 'zod'

const timeRangeSchema = z.object({
  start: z.string().regex(/^[0-2][0-9]:[0-5][0-9]$/, 'Expected HH:MM'),
  end: z.string().regex(/^[0-2][0-9]:[0-5][0-9]$/, 'Expected HH:MM'),
})

export const weekdayKeys = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'] as const
export type WeekdayKey = (typeof weekdayKeys)[number]

export const businessHoursSchema = z.object({
  timezone: z.string().min(3),
  weekly: z.object({
    mon: z.array(timeRangeSchema),
    tue: z.array(timeRangeSchema),
    wed: z.array(timeRangeSchema),
    thu: z.array(timeRangeSchema),
    fri: z.array(timeRangeSchema),
    sat: z.array(timeRangeSchema),
    sun: z.array(timeRangeSchema),
  }),
  holidays: z.array(z.string().regex(/^\d{4}-\d{2}-\d{2}$/)).default([]),
})

export const coverageSchema = z.discriminatedUnion('type', [
  z.object({
    type: z.literal('none'),
  }),
  z.object({
    type: z.literal('zip_list'),
    preResolveDeterministic: z.boolean().default(true),
    onCityZipMismatch: z.literal('needs_manual_review').default('needs_manual_review'),
    areas: z.array(
      z.object({
        name: z.string().min(1),
        zips: z.array(z.string().min(3)).min(1),
      }),
    ).min(1),
  }),
  z.object({
    type: z.literal('radius'),
    originLat: z.number().min(-90).max(90),
    originLng: z.number().min(-180).max(180),
    maxKm: z.number().positive(),
    pickupAllowed: z.boolean().default(false),
    geocoderTool: z.string().min(1),
  }),
])

export const workflowSchema = z
  .object({
    initialState: z.string().min(1),
    states: z.array(z.string().min(1)).min(1),
    transitions: z.record(z.string(), z.array(z.string())),
  })
  .superRefine((wf, ctx) => {
    const stateSet = new Set(wf.states)
    if (!stateSet.has(wf.initialState)) {
      ctx.addIssue({
        code: 'custom',
        message: `initialState "${wf.initialState}" must exist in states`,
      })
    }
    for (const [from, targets] of Object.entries(wf.transitions)) {
      if (!stateSet.has(from)) {
        ctx.addIssue({
          code: 'custom',
          message: `Transition source "${from}" is not declared in states`,
        })
      }
      for (const target of targets) {
        if (!stateSet.has(target)) {
          ctx.addIssue({
            code: 'custom',
            message: `Transition target "${target}" from "${from}" is not declared in states`,
          })
        }
      }
    }
  })

export const constraintRuleSchema = z
  .discriminatedUnion('rule', [
    z.object({
      rule: z.literal('not_in_past'),
      field: z.string().min(1),
      optional: z.boolean().default(false),
    }),
    z.object({
      rule: z.literal('within_business_hours'),
      fields: z.tuple([z.string().min(1), z.string().min(1)]),
      optional: z.boolean().default(false),
    }),
    z.object({
      rule: z.literal('min_lead_time'),
      field: z.string().min(1).optional(),
      fields: z.tuple([z.string().min(1), z.string().min(1)]).optional(),
      hours: z.number().positive(),
      optional: z.boolean().default(false),
    }),
  ])
  .superRefine((val, ctx) => {
    if (val.rule === 'min_lead_time' && !val.field && !val.fields) {
      ctx.addIssue({
        code: 'custom',
        message: 'min_lead_time requires either "field" or "fields"',
      })
    }
  })

export const externalToolSchema = z
  .object({
    name: z.string().regex(/^[a-z][a-z0-9_]{1,63}$/),
    tier: z.literal(0),
    description: z.string().min(5),
    endpoint: z.string().url().startsWith('https://', 'External tools must use HTTPS'),
    allowedDomains: z.array(z.string().min(3)).min(1),
    blockPrivateIps: z.literal(true).default(true),
    auth: z.literal('hmac_sha256'),
    replayProtection: z
      .object({
        includeTimestamp: z.literal(true).default(true),
        includeNonce: z.literal(true).default(true),
        maxSkewSeconds: z.number().int().min(30).max(300).default(300),
      })
      .default({ includeTimestamp: true, includeNonce: true, maxSkewSeconds: 300 }),
    timeoutMs: z.number().int().min(200).max(2000).default(2000),
    inputSchema: z.record(z.string(), z.unknown()),
    outputSchema: z.record(z.string(), z.unknown()),
  })
  .superRefine((tool, ctx) => {
    try {
      const host = new URL(tool.endpoint).hostname.toLowerCase()
      const allowed = tool.allowedDomains.map((d) => d.toLowerCase())
      if (!allowed.includes(host)) {
        ctx.addIssue({
          code: 'custom',
          message: `Endpoint host "${host}" must be listed in allowedDomains (SSRF guard)`,
        })
      }
    } catch {
      // handled by .url()
    }
  })

export const aiConfigSchema = z.object({
  enabled: z.boolean().default(false),
  primaryDeployment: z.string().min(1),
  guardClassifierDeployment: z.string().min(1),
  maxTokensPerTurn: z.number().int().min(64).max(1000).default(450),
  maxTurnsPerSession: z.number().int().min(3).max(50).default(25),
  budgets: z.object({
    maxSessionTokens: z.number().int().positive(),
    maxDailySessionsPerIp: z.number().int().positive(),
    maxDailyMessagesPerIp: z.number().int().positive(),
    dailyTenantUsdCap: z.number().positive(),
    dailyTenantTokens: z.number().int().positive(),
    alertThresholdPercent: z.number().int().min(10).max(95).default(70),
  }),
  enabledTools: z.array(z.string().min(1)),
  guardrails: z.object({
    forbidBindingPriceQuotes: z.boolean().default(true),
    forbidAutoConfirmBooking: z.boolean().default(true),
    piiDetectors: z.array(z.string().min(1)).default([]),
    tokenizeContactPiiBeforeLlm: z.boolean().default(false),
  }),
})

export const privacyProfileSchema = z.object({
  jurisdiction: z.string().min(2),
  privacyPolicyUrl: z.string().url(),
  aiDisclosure: z.record(z.string(), z.string().min(10)),
  conversationRetentionDays: z.number().int().min(1).max(365),
  leadRetentionDays: z.number().int().min(1).max(1825),
  deletionRequestEmail: z.string().email(),
})

export const notificationsSchema = z.object({
  mode: z.enum(['log_only', 'email', 'webhook']).default('log_only'),
  operatorEmails: z.array(z.string().email()).default([]),
  maxDailyOperatorEmails: z.number().int().min(1).max(500).default(20),
  overflowStrategy: z.enum(['grouped_digest', 'suppress']).default('grouped_digest'),
  replyTemplateSet: z.string().min(1).optional(),
})

export const tenantConfigSchema = z
  .object({
    tenantId: z.string().regex(/^tnt_[a-z0-9_]{2,48}$/),
    slug: z.string().regex(/^[a-z0-9-]{2,48}$/),
    status: z.enum(['active', 'paused', 'disabled']),
    folioPrefix: z.string().regex(/^[A-Z]{2,6}$/),
    customerLanguages: z.array(z.string().min(2)).min(1),
    operatorLanguage: z.string().min(2),
    allowedOrigins: z.array(z.string().url()).min(1),
    businessHours: businessHoursSchema,
    coverage: coverageSchema,
    workflow: workflowSchema,
    requestSchema: z.record(z.string(), z.unknown()),
    constraints: z.array(constraintRuleSchema).default([]),
    externalTools: z.array(externalToolSchema).default([]),
    ai: aiConfigSchema,
    privacyProfile: privacyProfileSchema,
    notifications: notificationsSchema.default({
      mode: 'log_only',
      operatorEmails: [],
      maxDailyOperatorEmails: 20,
      overflowStrategy: 'grouped_digest',
    }),
    fallbackContact: z.object({
      phoneE164: z.string().min(7).optional(),
      email: z.string().email().optional(),
      formUrl: z.string().url().optional(),
    }),
  })
  .superRefine((cfg, ctx) => {
    if (cfg.coverage.type === 'radius') {
      const geocoderTool = cfg.coverage.geocoderTool
      const hasTool = cfg.externalTools.some((t) => t.name === geocoderTool)
      if (!hasTool) {
        ctx.addIssue({
          code: 'custom',
          message: `Radius coverage references geocoderTool "${geocoderTool}" not declared in externalTools`,
        })
      }
    }
  })

export type TenantConfig = z.infer<typeof tenantConfigSchema>
export type ConstraintRule = z.infer<typeof constraintRuleSchema>
export type CoverageConfig = z.infer<typeof coverageSchema>
export type ExternalToolConfig = z.infer<typeof externalToolSchema>
