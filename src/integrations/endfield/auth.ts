import { z } from 'zod'
import type { EndfieldProfile } from '../../types/index.js'
import { buildSignHeaders } from './sign.js'

const AUTH_REFRESH_URL = 'https://zonai.skport.com/web/v1/auth/refresh'
const OAUTH_GRANT_URL = 'https://as.gryphline.com/user/oauth2/v2/grant'
const GENERATE_CRED_URL = 'https://zonai.skport.com/web/v1/user/auth/generate_cred_by_code'
const BINDING_URL = 'https://zonai.skport.com/api/v1/game/player/binding'
const ORIGIN = 'https://game.skport.com'
const USER_AGENT = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:147.0) Gecko/20100101 Firefox/147.0'

const envelopeSchema = z.object({
  code: z.number().optional(),
  status: z.number().optional(),
  data: z.unknown().optional(),
})
const signDataSchema = z.object({ token: z.string().min(1) })
const grantDataSchema = z.object({ code: z.string().min(1) })
const credentialDataSchema = z.object({ cred: z.string().min(1), token: z.string().min(1) })
const identifierSchema = z.union([z.string(), z.number()]).transform(String)
const bindingDataSchema = z.object({
  list: z.array(z.object({
    appCode: z.string(),
    bindingList: z.array(z.object({
      gameId: identifierSchema,
      roles: z.array(z.object({ roleId: identifierSchema, serverId: identifierSchema })).default([]),
    })),
  })),
})

export type AuthRefreshResult = { signToken: string }
export type SessionRenewalResult = AuthRefreshResult & { cred: string }

export class EndfieldAuthError extends Error {
  constructor(message: string, readonly loginRequired = false) {
    super(message)
    this.name = 'EndfieldAuthError'
  }
}

export interface EndfieldAuthClientOptions {
  appCode?: string
  timeoutMs?: number
}

function buildBaseHeaders(): Record<string, string> {
  return {
    accept: 'application/json, text/plain, */*',
    'content-type': 'application/json',
    origin: ORIGIN,
    referer: `${ORIGIN}/`,
    'user-agent': USER_AGENT,
    'sk-language': 'en',
  }
}

export class EndfieldAuthClient {
  private readonly appCode: string
  private readonly timeoutMs: number

  constructor(options: EndfieldAuthClientOptions = {}) {
    this.appCode = options.appCode ?? '6eb76d4e13aa36e6'
    this.timeoutMs = options.timeoutMs ?? 15000
  }

  private async request<T extends z.ZodTypeAny>(
    url: string, init: RequestInit, label: string, schema: T, accountApi = false,
  ): Promise<z.infer<T>> {
    let response: Response
    let text: string
    try {
      response = await fetch(url, { ...init, redirect: 'error', signal: AbortSignal.timeout(this.timeoutMs) })
      text = await response.text()
    }
    catch {
      // Fetch errors and response bodies can contain credentials. Log only fixed diagnostics.
      throw new EndfieldAuthError(`${label} request failed or timed out`)
    }

    let json: unknown
    try {
      json = JSON.parse(text)
    }
    catch {
      throw new EndfieldAuthError(`${label} returned invalid JSON (HTTP ${response.status})`)
    }
    const parsed = envelopeSchema.safeParse(json)
    if (!parsed.success) throw new EndfieldAuthError(`${label} returned an invalid response`)
    const code = accountApi ? parsed.data.status : parsed.data.code
    if (!response.ok || code !== 0) {
      const diagnostic = `${label} failed (HTTP ${response.status}, code ${code ?? 'missing'})`
      const loginRequired = accountApi
        ? response.status === 401 || [1, 2, 3, 5].includes(code ?? -1)
        : response.status === 401 || code === 10002
      const action = accountApi && loginRequired
        ? '; sign in to SKPORT and update the account token'
        : ''
      throw new EndfieldAuthError(`${diagnostic}${action}`, loginRequired)
    }
    const data = schema.safeParse(parsed.data.data)
    if (!data.success) throw new EndfieldAuthError(`${label} returned incomplete data`)
    return data.data
  }

  async refreshSignToken(profile: EndfieldProfile): Promise<AuthRefreshResult> {
    const data = await this.request(AUTH_REFRESH_URL, {
      method: 'GET',
      headers: { ...buildBaseHeaders(), cred: profile.cred, ...buildSignHeaders(profile, AUTH_REFRESH_URL, 'GET') },
    }, 'Sign token refresh', signDataSchema)
    return { signToken: data.token }
  }

  async renewSession(profile: EndfieldProfile, accountToken: string): Promise<SessionRenewalResult> {
    let token: string
    try {
      token = decodeURIComponent(accountToken.trim())
    }
    catch {
      throw new EndfieldAuthError('Account token has invalid URL encoding; copy its value again', true)
    }
    if (!token) throw new EndfieldAuthError('Account token is empty; sign in to SKPORT and update it', true)

    const grant = await this.request(OAUTH_GRANT_URL, {
      method: 'POST', headers: buildBaseHeaders(),
      body: JSON.stringify({ token, appCode: this.appCode, type: 0 }),
    }, 'Account authorization', grantDataSchema, true)
    const credentials = await this.request(GENERATE_CRED_URL, {
      method: 'POST', headers: { ...buildBaseHeaders(), platform: profile.platform, vName: profile.vName },
      body: JSON.stringify({ kind: 1, code: grant.code }),
    }, 'Session renewal', credentialDataSchema)

    const next = { ...profile, cred: credentials.cred, signToken: credentials.token }
    const bindings = await this.request(BINDING_URL, {
      method: 'GET',
      headers: { ...buildBaseHeaders(), cred: next.cred, ...buildSignHeaders(next, BINDING_URL, 'GET') },
    }, 'Account binding verification', bindingDataSchema)
    const ownsRole = bindings.list.some(app => app.appCode === 'endfield'
      && app.bindingList.some(binding => binding.roles.some(role =>
        `${binding.gameId}_${role.roleId}_${role.serverId}` === profile.skGameRole)))
    if (!ownsRole) {
      throw new EndfieldAuthError('Account token does not own the configured Endfield role; check the selected account', true)
    }
    return { cred: credentials.cred, signToken: credentials.token }
  }
}
