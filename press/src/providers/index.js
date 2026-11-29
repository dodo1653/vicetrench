// Which provider answers for a platform: the real one when its key is set, the mock otherwise (always with MOCK=1 or TEST=1).
import { psnProvider } from './psn.js'
import { xboxProvider } from './xbox.js'
import { mockProvider } from './mock.js'

export const PLATFORMS = ['psn', 'xbox']
const MOCK_NAME = /^[A-Za-z0-9][A-Za-z0-9 _-]{2,19}$/

export function isMock(platform, env) {
  if (env.MOCK === '1' || env.TEST === '1') return true
  return platform === 'psn' ? !env.NPSSO : !env.OPENXBL_KEY
}
export function providerFor(platform, env, store) {
  if (!PLATFORMS.includes(platform)) throw new Error('platform must be psn or xbox')
  if (isMock(platform, env)) return { ...mockProvider(platform, env, store), valid: (g) => MOCK_NAME.test(g) }
  return platform === 'psn' ? psnProvider(env, store) : xboxProvider(env, store)
}
