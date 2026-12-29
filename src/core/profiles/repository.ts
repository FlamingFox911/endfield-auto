import fs from 'node:fs/promises'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import type { EndfieldProfile, ProfilesFile } from '../../types/index.js'
import { logger } from '../../utils/logger.js'

const profileSchema = z.object({
  id: z.string().min(1),
  accountName: z.string().optional(),
  cred: z.string().default(''),
  skGameRole: z.string().min(1),
  platform: z.string().min(1),
  vName: z.string().min(1),
  signToken: z.string().optional(),
  signSecret: z.string().optional(),
  deviceId: z.string().optional(),
  accountToken: z.string().trim().min(1).optional(),
}).superRefine((profile, context) => {
  if (!profile.cred && !profile.accountToken) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ['cred'], message: 'Provide cred or accountToken' })
  }
  if (profile.accountToken && profile.signSecret) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ['signSecret'], message: 'Remove the signing override when using account-token renewal' })
  }
})

const profilesFileSchema = z.object({
  profiles: z.array(profileSchema).min(1),
})

export class ProfileRepository {
  readonly profilePath: string

  constructor(profilePath: string) {
    this.profilePath = profilePath
  }

  async load(): Promise<ProfilesFile> {
    try {
      const raw = await fs.readFile(this.profilePath, 'utf8')
      let parsed: unknown
      try {
        parsed = JSON.parse(raw)
      }
      catch {
        // JSON parse errors can quote credentials from the source text.
        throw new Error('Profile file contains invalid JSON; check its syntax')
      }
      const profilesFile = profilesFileSchema.parse(parsed) as ProfilesFile
      logger.debug('Profiles loaded', {
        path: this.profilePath,
        count: profilesFile.profiles.length,
      })
      return profilesFile
    }
    catch (error) {
      logger.error('Failed to load profiles', { path: this.profilePath, error })
      throw error
    }
  }

  async save(file: ProfilesFile): Promise<void> {
    const parsed = profilesFileSchema.parse(file) as ProfilesFile
    const payload = JSON.stringify(parsed, null, 2)
    await fs.mkdir(path.dirname(this.profilePath), { recursive: true })
    const temporaryPath = `${this.profilePath}.${randomUUID()}.tmp`
    try {
      await fs.writeFile(temporaryPath, payload, { encoding: 'utf8', mode: 0o600, flag: 'wx' })
      await fs.rename(temporaryPath, this.profilePath)
    }
    finally {
      await fs.rm(temporaryPath, { force: true })
    }
  }

  formatLabel(profile: EndfieldProfile, index?: number): string {
    const name = profile.accountName?.trim()
    if (name) return name
    if (typeof index === 'number') {
      return `Profile ${index}`
    }
    return 'Profile'
  }
}
