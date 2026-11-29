// Xbox through OpenXBL (xbl.io, secret OPENXBL_KEY): a gamertag is looked up to its xuid, the profile's Bio holds the link code,
// achievements come from the title GTA_XBOX_TITLEID (before release a GTA V title id works for testing).
import { xboxGrade } from '../points.js'

const API = 'https://xbl.io/api/v2'
const GAMERTAG = /^[A-Za-z][A-Za-z0-9 ]{0,14}(#\d{1,4})?$/

export function xboxProvider(env) {
  async function get(path) {
    const r = await fetch(API + path, { headers: { 'x-authorization': env.OPENXBL_KEY, accept: 'application/json', 'accept-language': 'en-US' } })
    if (r.status === 404) return null
    const j = await r.json().catch(() => null)
    if (!r.ok) { const e = new Error('Xbox: ' + (j?.error || j?.message || r.status)); e.status = r.status; throw e }
    return j
  }
  const setting = (u, id) => (u?.settings || []).find((s) => s.id === id)?.value
  return {
    platform: 'xbox', mock: false,
    valid: (g) => GAMERTAG.test(g),
    async profile(gamer) {
      const s = await get('/search/' + encodeURIComponent(gamer))
      const want = gamer.toLowerCase().replace(/\s+/g, ' ')
      const people = s?.people || s?.content?.people || []
      const hit = people.find((p) => [p.gamertag, p.modernGamertag, p.uniqueModernGamertag].some((t) => String(t || '').toLowerCase() === want)) || null
      if (!hit?.xuid) return null
      const a = await get('/account/' + hit.xuid)
      const u = a?.profileUsers?.[0]
      return { id: String(hit.xuid), gamer: setting(u, 'Gamertag') || hit.gamertag || gamer, avatar: setting(u, 'GameDisplayPicRaw') || hit.displayPicRaw || '', about: String(setting(u, 'Bio') || '') }
    },
    async trophies(acct) {
      if (!env.GTA_XBOX_TITLEID) throw new Error('GTA_XBOX_TITLEID is not set')
      const j = await get(`/achievements/player/${acct.account_id}/${env.GTA_XBOX_TITLEID}`)
      const out = []
      for (const a of j?.achievements || []) {
        if (a.progressState !== 'Achieved') continue
        const gs = +((a.rewards || []).find((r) => r.type === 'Gamerscore')?.value || 0)
        const pct = a.rarity?.currentPercentage
        out.push({ tid: String(a.id), name: a.name || `Achievement ${a.id}`, grade: xboxGrade(gs), gamerscore: gs, rarity: pct != null ? +pct : null, at: Date.parse(a.progression?.timeUnlocked) || Date.now() })
      }
      return out
    },
  }
}
