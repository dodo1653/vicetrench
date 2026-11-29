// PlayStation, the psn-api approach (github.com/achievements-app/psn-api): an NPSSO cookie (secret NPSSO, from a logged-in
// PlayStation account: https://ca.account.sony.com/api/v1/ssocookie) is exchanged for an access code, then an access token
// (refreshed with its refresh token). Profiles are read by online id (aboutMe holds the link code), trophies by
// npCommunicationId: GTA_PSN_NPCOMMID (the GTA 6 title; before release a GTA V id works for testing, e.g. NPWR06221_00 with
// GTA_PSN_SERVICE=trophy, the PS4 service; PS5 titles use trophy2). Trophy lists must be public on the player's account.
const AUTH = 'https://ca.account.sony.com/api/authz/v3/oauth'
const CLIENT = '09515159-7237-4370-9b40-3806e67c0891'
const BASIC = 'MDk1MTUxNTktNzIzNy00MzcwLTliNDAtMzgwNmU2N2MwODkxOnVjUGprYTV0bnRCMktxc1A='
const REDIRECT = 'com.scee.psxandroid.scecompcall://redirect'
const SCOPE = 'psn:mobile.v2.core psn:clientapp'
const API = 'https://m.np.playstation.com/api'
const PROFILE = 'https://us-prof.np.community.playstation.net/userProfile/v1/users'
const ONLINE_ID = /^[A-Za-z][A-Za-z0-9_-]{2,15}$/
const SIZES = ['s', 'm', 'l', 'xl']

export function psnProvider(env, store) {
  const service = env.GTA_PSN_SERVICE || 'trophy2'
  async function tokenFrom(form) {
    const r = await fetch(AUTH + '/token', { method: 'POST', headers: { authorization: 'Basic ' + BASIC, 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(form) })
    const j = await r.json().catch(() => ({}))
    if (!r.ok || !j.access_token) throw new Error('PlayStation sign-in failed (' + r.status + '): check NPSSO')
    const now = Date.now()
    const t = { access: j.access_token, exp: now + (j.expires_in || 3600) * 1000 - 60000, refresh: j.refresh_token, rexp: now + (j.refresh_token_expires_in || 0) * 1000 - 60000 }
    store.set('psn:token', JSON.stringify(t))
    return t.access
  }
  async function token() {
    const t = JSON.parse(store.get('psn:token') || 'null'), now = Date.now()
    if (t && t.exp > now) return t.access
    if (t && t.refresh && t.rexp > now) { try { return await tokenFrom({ refresh_token: t.refresh, grant_type: 'refresh_token', token_format: 'jwt', scope: SCOPE }) } catch {} }
    const q = new URLSearchParams({ access_type: 'offline', client_id: CLIENT, redirect_uri: REDIRECT, response_type: 'code', scope: SCOPE })
    const r = await fetch(AUTH + '/authorize?' + q, { headers: { cookie: 'npsso=' + env.NPSSO }, redirect: 'manual' })
    const loc = r.headers.get('location') || ''
    const code = /[?&]code=([^&]+)/.exec(loc)?.[1]
    if (!code) throw new Error('PlayStation sign-in failed: the NPSSO secret has expired, set a fresh one')
    return tokenFrom({ code: decodeURIComponent(code), redirect_uri: REDIRECT, grant_type: 'authorization_code', token_format: 'jwt' })
  }
  async function get(url) {
    const r = await fetch(url, { headers: { authorization: 'Bearer ' + (await token()), accept: 'application/json', 'accept-language': 'en-US' } })
    const j = await r.json().catch(() => ({}))
    if (!r.ok || j.error) { const e = new Error('PlayStation: ' + (j.error?.message || r.status)); e.status = r.status; e.code = j.error?.code; throw e }
    return j
  }
  async function titleNames() {   // the title's trophy names, cached for a day
    const k = 'psn:title:' + env.GTA_PSN_NPCOMMID, hit = store.get(k, 86400000)
    if (hit) return JSON.parse(hit)
    const j = await get(`${API}/trophy/v1/npCommunicationIds/${env.GTA_PSN_NPCOMMID}/trophyGroups/all/trophies?npServiceName=${service}`)
    const names = {}
    for (const t of j?.trophies || []) names[t.trophyId] = { name: t.trophyName, type: t.trophyType }
    store.set(k, JSON.stringify(names))
    return names
  }
  return {
    platform: 'psn', mock: false,
    valid: (g) => ONLINE_ID.test(g),
    async profile(gamer) {
      const fields = 'npId,onlineId,accountId,avatarUrls,aboutMe'
      const j = await get(`${PROFILE}/${encodeURIComponent(gamer)}/profile2?fields=${fields}`).catch((e) => { if (e.status === 404) return null; throw e })
      const p = j?.profile
      if (!p?.accountId) return null
      const av = [...(p.avatarUrls || [])].sort((a, b) => SIZES.indexOf(b.size) - SIZES.indexOf(a.size))[0]?.avatarUrl || ''
      return { id: String(p.accountId), gamer: p.onlineId || gamer, avatar: av, about: String(p.aboutMe || '') }
    },
    async trophies(acct) {
      if (!env.GTA_PSN_NPCOMMID) throw new Error('GTA_PSN_NPCOMMID is not set')
      const j = await get(`${API}/trophy/v1/users/${acct.account_id}/npCommunicationIds/${env.GTA_PSN_NPCOMMID}/trophyGroups/all/trophies?npServiceName=${service}`)
        .catch((e) => { if (e.status === 404) return null; throw e })   // never played the game: no trophies yet
      if (!j) return []
      const names = await titleNames().catch(() => ({}))
      const out = []
      for (const t of j.trophies || []) {
        if (!t.earned) continue
        const grade = String(t.trophyType || names[t.trophyId]?.type || '').toLowerCase()
        const rarity = t.trophyEarnedRate != null && t.trophyEarnedRate !== '' ? +t.trophyEarnedRate : null
        out.push({ tid: String(t.trophyId), name: names[t.trophyId]?.name || `Trophy ${t.trophyId}`, grade, gamerscore: null, rarity, at: Date.parse(t.earnedDateTime) || Date.now() })
      }
      return out
    },
  }
}
