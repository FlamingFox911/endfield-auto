import type { EndfieldProfile, ProfilesFile } from '../../types/index.js'
import { logger } from '../../utils/logger.js'
import { EndfieldAuthError, type EndfieldAuthClient, type SessionRenewalResult } from '../../integrations/endfield/auth.js'
import { ProfileRepository } from '../profiles/repository.js'
import { getAuthRecoveryMode, type AuthResult, type AuthRecoveryMode } from './types.js'

export interface AuthServiceOptions {
  authClient: Pick<EndfieldAuthClient, 'refreshSignToken' | 'renewSession'>
  profileRepository: ProfileRepository
  profilesFile: ProfilesFile
  formatProfileLabel: (profile: EndfieldProfile, index?: number) => string
}

export class AuthService {
  private readonly authClient: AuthServiceOptions['authClient']
  private readonly profileRepository: ProfileRepository
  private readonly profilesFile: ProfilesFile
  private readonly formatProfileLabel: (profile: EndfieldProfile, index?: number) => string
  private readonly inFlight = new Map<string, { modes: Set<AuthRecoveryMode>, promise: Promise<AuthRecoveryMode> }>()
  private saveQueue: Promise<void> = Promise.resolve()

  constructor(options: AuthServiceOptions) {
    this.authClient = options.authClient
    this.profileRepository = options.profileRepository
    this.profilesFile = options.profilesFile
    this.formatProfileLabel = options.formatProfileLabel
  }

  async refreshIfPossible(targetProfiles?: EndfieldProfile[]): Promise<void> {
    const profiles = targetProfiles ?? this.profilesFile.profiles
    for (const profile of profiles) {
      try {
        await this.refreshProfile(profile, profile.cred ? 'signing' : 'session')
      }
      catch (error) {
        const message = error instanceof Error ? error.message : String(error)
        logger.warn('Authentication refresh failed', { profile: this.formatProfileLabel(profile), error: message })
      }
    }
  }

  async recover(profile: EndfieldProfile, failure: AuthResult): Promise<void> {
    const mode = getAuthRecoveryMode(failure)
    if (mode) await this.refreshProfile(profile, mode)
  }

  async withRecovery<T extends AuthResult>(profile: EndfieldProfile, request: () => Promise<T>): Promise<T> {
    const attempted = new Set<AuthRecoveryMode>()
    let result = await request()
    let mode = getAuthRecoveryMode(result)
    while (mode && !attempted.has(mode)) {
      attempted.add(mode)
      logger.warn('Authentication failed; recovering and retrying', {
        profile: this.formatProfileLabel(profile),
        recovery: mode,
      })
      try {
        const recovered = await this.refreshProfile(profile, mode)
        attempted.add(recovered)
        // Session renewal replaces both credentials; another signing refresh cannot help.
        if (recovered === 'session') attempted.add('signing')
      }
      catch (error) {
        const message = error instanceof Error ? error.message : 'Authentication recovery failed'
        logger.warn('Authentication recovery failed', { profile: this.formatProfileLabel(profile), error: message })
        return { ...result, message }
      }
      result = await request()
      mode = getAuthRecoveryMode(result)
    }
    return result
  }

  private async refreshProfile(profile: EndfieldProfile, mode: AuthRecoveryMode): Promise<AuthRecoveryMode> {
    const pending = this.inFlight.get(profile.id)
    if (pending) {
      if (pending.modes.has('session') || mode === 'signing') return pending.promise
      // A signing refresh cannot satisfy a request to replace a rejected login credential.
      await pending.promise.catch(() => undefined)
      // The signing refresh may have fallen back to session renewal while we waited.
      if (pending.modes.has('session')) return pending.promise
      return this.refreshProfile(profile, mode)
    }
    const promise = Promise.resolve().then(() => this.performRefresh(profile, mode))
    this.inFlight.set(profile.id, { modes: new Set([mode]), promise })
    try {
      return await promise
    }
    finally {
      if (this.inFlight.get(profile.id)?.promise === promise) this.inFlight.delete(profile.id)
    }
  }

  private async performRefresh(profile: EndfieldProfile, mode: AuthRecoveryMode): Promise<AuthRecoveryMode> {
    const label = this.formatProfileLabel(profile)
    if (mode === 'session') {
      await this.renewSession(profile)
      return 'session'
    }
    logger.info('Refreshing sign token', { profile: label })
    try {
      const result = await this.authClient.refreshSignToken(profile)
      await this.persistCredentials(profile, result)
      logger.info('Sign token refreshed', { profile: label })
      return 'signing'
    }
    catch (error) {
      if (error instanceof EndfieldAuthError && error.loginRequired && profile.accountToken) {
        await this.renewSession(profile)
        return 'session'
      }
      throw error
    }
  }

  private async renewSession(profile: EndfieldProfile): Promise<void> {
    this.inFlight.get(profile.id)?.modes.add('session')
    const token = profile.accountToken?.trim()
    if (!token) {
      throw new EndfieldAuthError('Login session expired; sign in to SKPORT and set accountToken in the profile, or update its credentials', true)
    }
    const label = this.formatProfileLabel(profile)
    logger.info('Renewing login session using account token', { profile: label })
    const result = await this.authClient.renewSession(profile, token)
    await this.persistCredentials(profile, result)
    logger.info('Login session renewed and saved', { profile: label })
  }

  private async persistCredentials(profile: EndfieldProfile, updates: Partial<SessionRenewalResult>): Promise<void> {
    const pending = this.saveQueue.then(async () => {
      const nextFile = {
        profiles: this.profilesFile.profiles.map(current => current === profile ? { ...current, ...updates } : current),
      }
      await this.profileRepository.save(nextFile)
      // Publish the credential/token pair only after durable storage succeeds.
      Object.assign(profile, updates)
    })
    this.saveQueue = pending.catch(() => undefined)
    await pending
  }
}
