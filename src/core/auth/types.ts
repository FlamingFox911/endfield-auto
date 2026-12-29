export type AuthRecoveryMode = 'signing' | 'session'

export interface AuthResult {
  ok: boolean
  already?: boolean
  message: string
  httpStatus?: number
  apiCode?: number
}

export function getAuthRecoveryMode(result: AuthResult): AuthRecoveryMode | undefined {
  if (result.ok || result.already) return undefined
  const message = result.message.toLowerCase()
  if (result.apiCode === 10002 || message.includes('not logged in')) return 'session'
  if (result.apiCode === 10000 || result.httpStatus === 401
    || message.includes('http 401') || message.includes('request exception')) return 'signing'
  return undefined
}
