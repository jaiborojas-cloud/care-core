import type { TurnstileVerifierPort } from '../../ports/integrations.js'

interface TurnstileVerifyResponse {
  success: boolean
  'error-codes'?: string[]
}

export class CloudflareTurnstileVerifier implements TurnstileVerifierPort {
  constructor(
    private readonly secretKey: string,
    private readonly timeoutMs = 4000,
  ) {
    if (!secretKey) {
      throw new Error('CloudflareTurnstileVerifier requires TURNSTILE_SECRET_KEY')
    }
  }

  async verify(
    token: string,
    remoteIp?: string,
  ): Promise<{ ok: boolean; errorCodes?: string[] }> {
    const body = new URLSearchParams({
      secret: this.secretKey,
      response: token,
    })
    if (remoteIp) {
      body.set('remoteip', remoteIp)
    }

    const res = await fetch('https://challenges.cloudflare.com/turnstile/v0/siteverify', {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body,
      signal: AbortSignal.timeout(this.timeoutMs),
    })

    if (!res.ok) {
      return { ok: false, errorCodes: [`http_${res.status}`] }
    }

    const data = (await res.json()) as TurnstileVerifyResponse
    return {
      ok: Boolean(data.success),
      errorCodes: data['error-codes'],
    }
  }
}

/**
 * Explicit local-only verifier for tests and offline development.
 * Never enabled unless TURNSTILE_MODE=disabled_local in non-production.
 */
export class LocalDevTurnstileVerifier implements TurnstileVerifierPort {
  constructor(private readonly acceptedTokens: Set<string> | null = null) {}

  async verify(token: string): Promise<{ ok: boolean; errorCodes?: string[] }> {
    if (!token) return { ok: false, errorCodes: ['missing-input-response'] }
    if (this.acceptedTokens && !this.acceptedTokens.has(token)) {
      return { ok: false, errorCodes: ['invalid-input-response'] }
    }
    return { ok: true }
  }
}
