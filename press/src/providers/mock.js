// The mock provider: used while a platform's keys are missing (NPSSO for PlayStation, OPENXBL_KEY for Xbox), or with MOCK=1.
//   Profiles: every gamer name exists. A name that starts with "test" has the code it was issued in its bio, so the link flow can
//   be demoed end to end; any other name has a bio without it (the link is refused). TEST mode can override a bio (/test/bio).
//   Trophies: a deterministic stream that starts when the account is linked: trophy i unlocks at
//   linkedAt + (i + 1) x step, plus a fixed jitter of up to half a step (step = MOCK_STEP_SECS, default 1800 s).
//   Everything it returns carries mock: true.
import { xboxGrade } from '../points.js'

// FNV-1a, enough for deterministic fake data
export function hash32(s) { let h = 0x811c9dc5; for (const ch of String(s)) { h ^= ch.codePointAt(0); h = Math.imul(h, 0x01000193) >>> 0 } return h >>> 0 }

// [name, PlayStation grade, Xbox gamerscore, rarity %]
const LIST = [
  ['First Job', 'bronze', 10, 71.2], ['Clean Getaway', 'bronze', 10, 58.4], ['Wheelman', 'bronze', 15, 49.9], ['Gator Bait', 'bronze', 10, 37.1],
  ['Swamp Runner', 'bronze', 15, 33.6], ['Off the Grid', 'silver', 25, 28.8], ['Two Hearts', 'bronze', 10, 44.0], ['Bail Money', 'bronze', 15, 26.3],
  ['Neon Nights', 'silver', 30, 22.7], ['Beach Patrol', 'bronze', 10, 31.5], ['Tow Truck Hero', 'bronze', 15, 18.9], ['Five Star Escape', 'silver', 30, 14.2],
  ['Inside Man', 'silver', 25, 16.6], ['Airboat Ace', 'bronze', 15, 12.4], ['Keys to the City', 'gold', 50, 9.8], ['Storm Chaser', 'silver', 30, 7.9],
  ['Heavy Hitter', 'bronze', 20, 11.3], ['Paper Trail', 'silver', 25, 6.4], ['No Witnesses', 'gold', 50, 5.6], ['Ghost Driver', 'gold', 60, 4.1],
  ['Bank Holiday', 'silver', 30, 4.8], ['Untouchable', 'gold', 75, 2.9], ['Kingpin', 'gold', 90, 1.7], ['Legend of the Keys', 'platinum', 100, 0.9],
]
export const MOCK_TROPHIES = LIST.length
const AVATAR = (seed) => `https://api.dicebear.com/9.x/shapes/svg?seed=${encodeURIComponent(seed)}`

export function mockProvider(platform, env, store) {
  const step = Math.max(1, +(env.MOCK_STEP_SECS || 1800)) * 1000
  return {
    platform, mock: true,
    async profile(gamer, ctx = {}) {
      const g = String(gamer).trim(), key = g.toLowerCase()
      const over = store.get(`mockbio:${platform}:${key}`)
      const about = over != null ? over : key.startsWith('test') && ctx.code ? `grinding every night. ${ctx.code}` : 'here for the heists'
      return { id: `mock-${platform}-${hash32(platform + ':' + key).toString(16)}`, gamer: g, avatar: AVATAR(platform + key), about, mock: true }
    },
    async trophies(acct, now = Date.now()) {
      const out = [], h = hash32(acct.platform + ':' + acct.gkey)
      for (let i = 0; i < LIST.length; i++) {
        const at = acct.linked_at + (i + 1) * step + (hash32(h + ':' + i) % Math.floor(step / 2))
        if (at > now) break
        const [name, grade, gs, rarity] = LIST[i]
        out.push(platform === 'xbox'
          ? { tid: 'm' + i, name, grade: xboxGrade(gs), gamerscore: gs, rarity, at, mock: true }
          : { tid: 'm' + i, name, grade, gamerscore: null, rarity, at, mock: true })
      }
      return out
    },
  }
}
