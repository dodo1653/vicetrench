// Vicetrench's press: get paid in SOL to play GTA VI. Players link a PlayStation or Xbox account to a Solana wallet; every GTA VI
// trophy or achievement they unlock earns points; every round (ROUND_MINS, default 6 h) the SOL in the press hot wallet above
// RESERVE_SOL is paid straight to the players' wallets, split by the points earned that round. No claim step, no swap: the hot
// wallet pushes plain System Program transfers, and every transaction is listed in /payouts so anyone can check it on chain.
//
//   POST /link/start { platform: psn|xbox, gamer, wallet }          → { code, message, expiresAt, where }   (code bound to gamer + wallet, 30 min)
//   POST /link/check { platform, gamer, wallet, signature }        the wallet signs `message` ("Vicetrench link\n<platform>:<gamer>\n<code>");
//                                                                  the press reads the profile (PSN About me / Xbox bio) for the code → linked
//   GET  /stats                                                    { players, pointsTotal, pointsThisRound, trophies, paidTotalLamports, rounds,
//                                                                    poolLamports, nextRoundAt, hot, mint, minHold, mock }
//   GET  /board?limit=50&platform=                                 { rows: [{ rank, platform, gamer, avatar, points, trophies: { bronze, silver, gold, platinum },
//                                                                    paidLamports, lastTrophy }] }
//   GET  /player/:platform/:gamer                                  { platform, gamer, avatar, points, rank, paidLamports, trophies: [{ name, grade, at, points, rarity }], linkedAt }
//   GET  /resolve/:platform/:gamer                                 { platform, gamer, wallet, avatar } (pay a friend by gamertag; 404 { error: 'not linked' })
//   GET  /me?wallet=                                               { accounts, points, pointsThisRound, paidLamports, eligible, hold, minHold, nextRoundAt }
//   GET  /feed                                                     the last 30 unlocks [{ platform, gamer, name, grade, points, at }]
//   GET  /payouts                                                  the last 50 rounds, newest first:
//                                                                  [{ round, at, status, budgetLamports, paidLamports, points, players, excluded, carried, note,
//                                                                     txs: [{ sig, recipients: [{ wallet, platform, gamer, points, lamports }] }], excludedAccounts }]
//   GET  /payouts/:round                                           one round, the same shape (404 when there is no such round)
//   Admin (Authorization: Bearer <ADMIN_KEY or the key derived from MASTER>): POST /admin/round, POST /admin/poll, GET /admin/state,
//   POST /admin/unlink { platform, gamer }
// Amounts are lamports (integers; 1 SOL = 1,000,000,000); `hold` is whole $VICETRENCH; times are ms since the epoch. Records from the
// mock provider carry mock: true.
//
// A round, step by step (runs at every ROUND_MINS boundary of UTC time, e.g. 00:00 / 06:00 / 12:00 / 18:00 for 360):
//   1. points: every payable trophy not yet in a round (unlocked after its account was linked). None → 'skipped'.
//   2. budget = hot wallet balance − RESERVE_SOL. Under MIN_ROUND_SOL → 'skipped', nothing is touched: the points carry over.
//   3. eligibility: with VICETRENCH_MINT set, a wallet must hold MIN_HOLD whole tokens right now (any token account of the mint);
//      with VICETRENCH_MINT empty there is no hold check and everyone with points is paid. Ineligible accounts' points are dropped
//      for good (recorded with eligible = 0 under excludedAccounts).
//   4. split: lamports = floor(budget × account points / eligible points), per account; the rounding dust stays in the hot wallet.
//      A wallet that does not exist on chain yet must receive at least the rent minimum (890,880 lamports) or the transfer fails:
//      such a wallet's points carry to the next round instead (counted as `carried`), and the split is done again without it.
//   5. pay: one transfer per wallet, up to 18 wallets per transaction. Each transaction's signature and expiry block height are
//      stored BEFORE it is sent. A transaction is only ever rebuilt once the old one can no longer land (it failed on chain, or
//      the finalized chain is past its last valid block height and it is not there), so a crash or a retry never pays twice.
//      A batch that fails on chain 3 times is voided: its SOL stays in the hot wallet and its accounts' points carry over.
//   6. the round is 'paid' (or 'partial' with a voided batch) when every batch has landed. A new round never starts while one is
//      still sending; the clock keeps settling it.
import { DurableObject } from 'cloudflare:workers'
import { Connection, PublicKey } from '@solana/web3.js'
import nacl from 'tweetnacl'
import bs58 from 'bs58'
import { hotKey, adminKey } from './keys.js'
import { pointsOf, GRADES } from './points.js'
import { providerFor, isMock, PLATFORMS } from './providers/index.js'
import { mintInfo, holdings, accountsInfo, transferTx, sendAndWait, sigState, sigStatus, TX_MAX } from './chain.js'

const cors = { 'access-control-allow-origin': '*', 'access-control-allow-headers': 'content-type, authorization', 'access-control-allow-methods': 'GET,POST,OPTIONS' }
const json = (b, s = 200, cache = 'no-store') => new Response(JSON.stringify(b, (k, v) => (typeof v === 'bigint' ? v.toString() : v)), { status: s, headers: { 'content-type': 'application/json', 'cache-control': cache, ...cors } })
const clean = (s, n = 40) => String(s ?? '').replace(/[\u0000-\u001f<>]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, n)
const keyOf = (g) => clean(g).toLowerCase()
const CODE_ABC = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ'
const newCode = () => 'VT-' + Array.from(crypto.getRandomValues(new Uint8Array(4)), (b) => CODE_ABC[b % 32]).join('')
const MIN = 60000, HOUR = 60 * MIN
const CODE_TTL = 30 * MIN
const BATCH = 20                    // accounts polled per alarm
const MAX_FAILS = 3                 // a payment batch that fails on chain this often is voided (its SOL and points carry over)
const LAMP = 1_000_000_000
const pk = (s) => { try { return new PublicKey(String(s).trim()).toBase58() } catch { throw new Error('that is not a Solana wallet address') } }
export const linkMessage = (platform, gamer, code) => `Vicetrench link\n${platform}:${gamer}\n${code}`
const WHERE = { psn: 'PlayStation: Profile > Edit profile > About me', xbox: 'Xbox: Profile > Customize profile > Bio' }
const sol = (v, d) => BigInt(Math.round((+(v ?? d)) * LAMP))

function sigBytes(s) {
  if (Array.isArray(s)) return Uint8Array.from(s)
  const t = String(s || '').trim()
  try { const b = bs58.decode(t); if (b.length === 64) return b } catch {}
  try { const b = Uint8Array.from(atob(t), (c) => c.charCodeAt(0)); if (b.length === 64) return b } catch {}
  return null
}
export function verifySig(message, signature, wallet) {
  const sig = sigBytes(signature)
  if (!sig) return false
  try { return nacl.sign.detached.verify(new TextEncoder().encode(message), sig, new PublicKey(wallet).toBytes()) } catch { return false }
}
// whole tokens (a decimal string or number) to raw units
function toRaw(v, decimals) {
  const [i, f = ''] = String(v || '0').trim().split('.')
  return BigInt(i || '0') * 10n ** BigInt(decimals) + BigInt((f + '0'.repeat(decimals)).slice(0, decimals) || '0')
}
const ui = (raw, decimals) => Number(BigInt(raw || 0)) / 10 ** decimals
// round boundaries: every `ms` of UTC time since the epoch; the latest one at or before t and the next one after it
function slots(t, ms) { const last = Math.floor(t / ms) * ms; return { last, next: last + ms } }

export default {
  async fetch(req, env) {
    if (req.method === 'OPTIONS') return new Response(null, { headers: cors })
    return env.PRESS.get(env.PRESS.idFromName('vicetrench-1')).fetch(req)
  },
}

export class Press extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env); this.env = env; this.sql = ctx.storage.sql
    this.sql.exec(`CREATE TABLE IF NOT EXISTS accounts (platform TEXT, gkey TEXT, gamer TEXT, account_id TEXT, avatar TEXT, wallet TEXT, linked_at INTEGER, mock INTEGER DEFAULT 0,
      points INTEGER DEFAULT 0, n_bronze INTEGER DEFAULT 0, n_silver INTEGER DEFAULT 0, n_gold INTEGER DEFAULT 0, n_platinum INTEGER DEFAULT 0,
      last_name TEXT, last_grade TEXT, last_at INTEGER, next_poll INTEGER DEFAULT 0, last_poll INTEGER, fails INTEGER DEFAULT 0, last_err TEXT,
      PRIMARY KEY (platform, gkey))`)
    this.sql.exec('CREATE UNIQUE INDEX IF NOT EXISTS accounts_wallet ON accounts (platform, wallet)')
    this.sql.exec('CREATE UNIQUE INDEX IF NOT EXISTS accounts_id ON accounts (platform, account_id)')
    this.sql.exec('CREATE INDEX IF NOT EXISTS accounts_points ON accounts (points DESC)')
    this.sql.exec(`CREATE TABLE IF NOT EXISTS pending (platform TEXT, gkey TEXT, gamer TEXT, wallet TEXT, code TEXT, created INTEGER, expires INTEGER, tries INTEGER DEFAULT 0,
      last_check INTEGER DEFAULT 0, PRIMARY KEY (platform, gkey, wallet))`)
    // payable = unlocked after the account was linked; round_id = the round that used its points (NULL: not yet, they count this round)
    this.sql.exec(`CREATE TABLE IF NOT EXISTS trophies (platform TEXT, gkey TEXT, tid TEXT, name TEXT, grade TEXT, gamerscore INTEGER, rarity REAL, at INTEGER, points INTEGER,
      payable INTEGER, round_id INTEGER, mock INTEGER DEFAULT 0, seen_at INTEGER, PRIMARY KEY (platform, gkey, tid))`)
    this.sql.exec('CREATE INDEX IF NOT EXISTS trophies_at ON trophies (at DESC)')
    this.sql.exec('CREATE INDEX IF NOT EXISTS trophies_open ON trophies (round_id, payable)')
    // rounds: status skipped | no eligible wallet | sending | paid | partial
    this.sql.exec(`CREATE TABLE IF NOT EXISTS rounds (id INTEGER PRIMARY KEY AUTOINCREMENT, at INTEGER, slot INTEGER, status TEXT, budget INTEGER DEFAULT 0, points INTEGER DEFAULT 0,
      players INTEGER DEFAULT 0, excluded INTEGER DEFAULT 0, carried INTEGER DEFAULT 0, note TEXT, done_at INTEGER)`)
    // credits: one row per account in a round (eligible = 0: excluded, points dropped; carried = 1: points carry, nothing sent); batch = its transaction
    this.sql.exec(`CREATE TABLE IF NOT EXISTS credits (round_id INTEGER, platform TEXT, gkey TEXT, gamer TEXT, wallet TEXT, points INTEGER, hold TEXT, eligible INTEGER,
      carried INTEGER DEFAULT 0, lamports INTEGER DEFAULT 0, batch INTEGER)`)
    this.sql.exec('CREATE INDEX IF NOT EXISTS credits_round ON credits (round_id, batch)')
    this.sql.exec('CREATE INDEX IF NOT EXISTS credits_acct ON credits (platform, gkey)')
    this.sql.exec('CREATE INDEX IF NOT EXISTS credits_wallet ON credits (wallet)')
    // batches: one payment transaction each; status new | sending | ok | void. sig + lvbh are written before the transaction is sent.
    this.sql.exec(`CREATE TABLE IF NOT EXISTS batches (round_id INTEGER, idx INTEGER, sig TEXT, lvbh INTEGER, status TEXT, tries INTEGER DEFAULT 0, fails INTEGER DEFAULT 0,
      err TEXT, sent_at INTEGER, done_at INTEGER, PRIMARY KEY (round_id, idx))`)
    this.sql.exec('CREATE TABLE IF NOT EXISTS kv (k TEXT PRIMARY KEY, v TEXT, at INTEGER)')
    this.c = new Connection(env.RPC_URL || 'https://solana-rpc.publicnode.com', 'confirmed')
    this.kv = {
      get: (k, maxAge) => { const r = this.sql.exec('SELECT v, at FROM kv WHERE k = ?', k).toArray()[0]; return r && (!maxAge || Date.now() - r.at < maxAge) ? r.v : null },
      set: (k, v) => { if (v == null) this.sql.exec('DELETE FROM kv WHERE k = ?', k); else this.sql.exec('INSERT OR REPLACE INTO kv (k, v, at) VALUES (?, ?, ?)', k, String(v), Date.now()) },
    }
    if (!this.kv.get('round:slot')) this.kv.set('round:slot', slots(Date.now(), this.roundMs).last)   // no catch-up round on the first boot
    this.cache = new Map()
    this.busy = new Set()
  }
  get test() { return this.env.TEST === '1' }
  // mock trophies earn points on the board but are only PAID in test mode or with PAY_MOCK=1 (a devnet trial): a live press with no
  // PlayStation / Xbox key must never pay real SOL for example trophies
  get payMock() { return this.test || this.env.PAY_MOCK === '1' }
  get master() { if (!this.env.MASTER) throw new Error('MASTER is not set'); return this.env.MASTER }
  get pollMs() { return Math.max(1, +(this.env.POLL_SECS || 1800)) * 1000 }
  get roundMs() { return Math.max(1, +(this.env.ROUND_MINS || 360)) * MIN }
  get mint() { return String(this.env.VICETRENCH_MINT || '').trim() }
  get reserve() { return sol(this.env.RESERVE_SOL, 0.05) }
  get minRound() { return sol(this.env.MIN_ROUND_SOL, 0.01) }
  async hot() { return this.hotKp || (this.hotKp = await hotKey(this.master)) }
  async cached(k, ms, fn) { const h = this.cache.get(k); if (h && Date.now() - h.at < ms) return h.v; const v = await fn(); this.cache.set(k, { v, at: Date.now() }); return v }
  async mintMeta() { if (!this.mint) return null; return this.mi || (this.mi = await mintInfo(this.c, this.mint)) }
  get decimals() { return this.mi?.decimals ?? +(this.kv.get('mint:decimals') ?? 6) }

  async fetch(req) {
    const u = new URL(req.url), q = u.searchParams, p = u.pathname
    const body = req.method === 'POST' ? await req.json().catch(() => ({})) : null
    try {
      if (!this.armed && !this.test) { this.armed = true; await this.schedule() }
      if (this.mint && !this.mi) await this.mintMeta().then((m) => this.kv.set('mint:decimals', m.decimals)).catch(() => {})
      if (p === '/') return json({ vicetrench: 'press' })
      if (p === '/stats') return json(await this.stats(), 200, 'public, max-age=10')
      if (p === '/board') return json(this.board(q.get('limit'), q.get('platform')), 200, 'public, max-age=10')
      if (p === '/feed') return json(this.feed(), 200, 'public, max-age=10')
      if (p === '/payouts') return json(this.payouts(), 200, 'public, max-age=30')
      const po = /^\/payouts\/(\d{1,12})$/.exec(p)
      if (po) { const r = this.roundOut(+po[1]); return r ? json(r, 200, 'public, max-age=30') : json({ error: 'no such round' }, 404) }
      const pl = /^\/player\/(psn|xbox)\/([^/]{1,60})$/.exec(p)
      if (pl) return json(this.player(pl[1], decodeURIComponent(pl[2])), 200, 'public, max-age=10')
      const rs = /^\/resolve\/(psn|xbox)\/([^/]{1,60})$/.exec(p)
      if (rs) { const r = this.resolve(rs[1], decodeURIComponent(rs[2])); return r ? json(r, 200, 'public, max-age=10') : json({ error: 'not linked' }, 404) }
      if (p === '/me') return json(await this.me(q.get('wallet')))
      if (p === '/link/start' && body) return json(await this.linkStart(body))
      if (p === '/link/check' && body) return json(await this.linkCheck(body))
      if (p.startsWith('/admin/')) {
        if (!(await this.isAdmin(req))) return json({ error: 'not allowed' }, 401)
        if (p === '/admin/round') return json(await this.round())
        if (p === '/admin/poll') return json(await this.poll(true))
        if (p === '/admin/state') return json(await this.state())
        if (p === '/admin/unlink' && body) return json(this.unlink(body))
      }
      if (this.test) {   // CI only: mock bios, polling and rounds on demand (TEST mode never runs them by itself)
        if (p === '/test/bio' && body) { this.kv.set(`mockbio:${body.platform}:${keyOf(body.gamer)}`, body.bio ?? null); return json({ ok: true }) }
        if (p === '/test/tick') return json(await this.poll(true))
        // crash: 'beforeSend' stops right after a transaction is signed and stored (the worker died before sending it),
        //        'afterSend' stops after it landed but before it is marked paid (the worker died before writing that down)
        if (p === '/test/round') return json(await this.round({ crash: body?.crash || null }))
      }
      return json({ error: 'not found' }, 404)
    } catch (e) { return json({ error: String(e.message || e).slice(0, 240) }, 400) }
  }

  async isAdmin(req) {
    const h = (req.headers.get('authorization') || '').replace(/^Bearer\s+/i, '').trim()
    if (!h) return false
    if (this.env.ADMIN_KEY && h === this.env.ADMIN_KEY) return true
    return h === (await adminKey(this.master))
  }

  // ---------------------------------------------------------------- linking
  provider(platform) { return providerFor(platform, this.env, this.kv) }
  acct(platform, gkey) { return this.sql.exec('SELECT * FROM accounts WHERE platform = ? AND gkey = ?', platform, gkey).toArray()[0] }

  async linkStart({ platform, gamer, wallet }) {
    const prov = this.provider(platform)
    const g = clean(gamer, 24)
    if (!prov.valid(g)) throw new Error(platform === 'psn' ? 'that is not a PSN online id' : 'that is not an Xbox gamertag')
    const w = pk(wallet), gkey = keyOf(g)
    const a = this.acct(platform, gkey)
    if (a && a.wallet !== w) throw new Error('that account is already linked to another wallet')
    if (a) return { linked: true, platform, gamer: a.gamer }
    const mine = this.sql.exec('SELECT gamer FROM accounts WHERE platform = ? AND wallet = ?', platform, w).toArray()[0]
    if (mine) throw new Error(`this wallet already has ${platform === 'psn' ? 'a PlayStation' : 'an Xbox'} account linked (${mine.gamer})`)
    const now = Date.now()
    this.sql.exec('DELETE FROM pending WHERE expires < ?', now)
    if (this.sql.exec('SELECT COUNT(*) n FROM pending WHERE wallet = ?', w).one().n >= 10) throw new Error('too many codes open for this wallet: use one or wait 30 minutes')
    const code = newCode(), expiresAt = now + CODE_TTL
    this.sql.exec('INSERT OR REPLACE INTO pending (platform, gkey, gamer, wallet, code, created, expires) VALUES (?, ?, ?, ?, ?, ?, ?)', platform, gkey, g, w, code, now, expiresAt)
    return { code, message: linkMessage(platform, g, code), expiresAt, where: WHERE[platform] }
  }

  async linkCheck({ platform, gamer, wallet, signature }) {
    const prov = this.provider(platform)
    const w = pk(wallet), gkey = keyOf(gamer), now = Date.now()
    const pend = this.sql.exec('SELECT * FROM pending WHERE platform = ? AND gkey = ? AND wallet = ?', platform, gkey, w).toArray()[0]
    if (!pend || pend.expires < now) throw new Error('no open code for this account and wallet: start again')
    const ok = verifySig(linkMessage(platform, pend.gamer, pend.code), signature, w) || verifySig(linkMessage(platform, clean(gamer, 24), pend.code), signature, w)
    if (!ok) throw new Error('the signature does not match this wallet and code')
    if (!this.test && now - pend.last_check < 5000) throw new Error('wait a few seconds before checking again')
    if (pend.tries >= 40) throw new Error('too many checks: start again')
    this.sql.exec('UPDATE pending SET tries = tries + 1, last_check = ? WHERE platform = ? AND gkey = ? AND wallet = ?', now, platform, gkey, w)
    const prof = await prov.profile(pend.gamer, { code: pend.code })
    if (!prof) throw new Error(platform === 'psn' ? 'no PlayStation account with that online id' : 'no Xbox account with that gamertag')
    if (!String(prof.about || '').toUpperCase().includes(pend.code)) throw new Error(`${pend.code} is not in your ${platform === 'psn' ? 'About me' : 'bio'} yet: save it there, then check again (it can take a minute to show)`)
    const a = this.acct(platform, gkey)
    if (a && a.wallet !== w) throw new Error('that account is already linked to another wallet')
    if (this.sql.exec('SELECT 1 FROM accounts WHERE platform = ? AND wallet = ? AND gkey != ?', platform, w, gkey).toArray().length) throw new Error('this wallet already has an account linked on that platform')
    const byId = this.sql.exec('SELECT gkey, wallet FROM accounts WHERE platform = ? AND account_id = ?', platform, String(prof.id)).toArray()[0]
    if (byId && byId.gkey !== gkey) throw new Error('that account is already linked under its old name')
    if (!a) {
      this.sql.exec('INSERT INTO accounts (platform, gkey, gamer, account_id, avatar, wallet, linked_at, mock, next_poll) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
        platform, gkey, clean(prof.gamer, 24), String(prof.id), String(prof.avatar || '').slice(0, 400), w, now, prof.mock ? 1 : 0, now + (this.test ? this.pollMs : 0))
    }
    this.sql.exec('DELETE FROM pending WHERE platform = ? AND (gkey = ? OR wallet = ?)', platform, gkey, w)
    if (!this.test) await this.wake(1000)
    const r = this.acct(platform, gkey)
    return { linked: true, platform, gamer: r.gamer, avatar: r.avatar, linkedAt: r.linked_at, ...(r.mock ? { mock: true } : {}) }
  }

  unlink({ platform, gamer }) {
    const gkey = keyOf(gamer)
    this.sql.exec('DELETE FROM accounts WHERE platform = ? AND gkey = ?', platform, gkey)
    return { ok: true }
  }

  // ---------------------------------------------------------------- polling trophies
  async poll(all = false) {
    const now = Date.now()
    const rows = all ? this.sql.exec('SELECT * FROM accounts').toArray() : this.sql.exec('SELECT * FROM accounts WHERE next_poll <= ? ORDER BY next_poll LIMIT ?', now, BATCH).toArray()
    let added = 0, failed = 0
    for (let i = 0; i < rows.length; i += 4) {
      await Promise.all(rows.slice(i, i + 4).map(async (a) => {
        try {
          const list = await this.provider(a.platform).trophies(a, Date.now())
          added += this.storeTrophies(a, list)
          this.sql.exec('UPDATE accounts SET next_poll = ?, last_poll = ?, fails = 0, last_err = NULL WHERE platform = ? AND gkey = ?', Date.now() + this.pollMs, Date.now(), a.platform, a.gkey)
        } catch (e) {
          failed++
          const back = Math.min(this.pollMs * 2 ** Math.min(a.fails + 1, 5), 12 * HOUR)   // backoff on errors, up to 12 h
          this.sql.exec('UPDATE accounts SET next_poll = ?, fails = fails + 1, last_err = ? WHERE platform = ? AND gkey = ?', Date.now() + back, String(e.message || e).slice(0, 200), a.platform, a.gkey)
        }
      }))
    }
    return { polled: rows.length, added, failed }
  }

  storeTrophies(a, list) {
    let n = 0
    const now = Date.now()
    for (const t of list || []) {
      if (!t || !t.tid || !GRADES.includes(t.grade)) continue
      const pts = pointsOf(a.platform, t)
      const at = Math.min(+t.at || now, now)
      const cur = this.sql.exec(`INSERT OR IGNORE INTO trophies (platform, gkey, tid, name, grade, gamerscore, rarity, at, points, payable, round_id, mock, seen_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?)`, a.platform, a.gkey, String(t.tid), clean(t.name, 80), t.grade, t.gamerscore ?? null,
        t.rarity ?? null, at, pts, at >= a.linked_at && (!t.mock || this.payMock) ? 1 : 0, t.mock ? 1 : 0, now)
      cur.toArray()
      n += cur.rowsWritten > 0 ? 1 : 0
    }
    if (n) {
      const s = this.sql.exec(`SELECT COALESCE(SUM(points), 0) pts, SUM(grade = 'bronze') b, SUM(grade = 'silver') s, SUM(grade = 'gold') g, SUM(grade = 'platinum') p
        FROM trophies WHERE platform = ? AND gkey = ?`, a.platform, a.gkey).one()
      const last = this.sql.exec('SELECT name, grade, at FROM trophies WHERE platform = ? AND gkey = ? ORDER BY at DESC LIMIT 1', a.platform, a.gkey).one()
      this.sql.exec('UPDATE accounts SET points = ?, n_bronze = ?, n_silver = ?, n_gold = ?, n_platinum = ?, last_name = ?, last_grade = ?, last_at = ? WHERE platform = ? AND gkey = ?',
        s.pts, s.b || 0, s.s || 0, s.g || 0, s.p || 0, last.name, last.grade, last.at, a.platform, a.gkey)
    }
    return n
  }

  // ---------------------------------------------------------------- rounds
  // Run a round: finish the one still sending if there is one (resumed: true), otherwise open a new one and pay it.
  async round({ crash = null } = {}) {
    if (this.busy.has('round')) throw new Error('a round is already running')
    this.busy.add('round')
    try {
      const open = this.sql.exec("SELECT id FROM rounds WHERE status = 'sending' ORDER BY id LIMIT 1").toArray()[0]
      if (open) return { resumed: true, ...(await this.settle(open.id, crash)) }
      const id = await this.openRound()
      return this.sql.exec('SELECT status FROM rounds WHERE id = ?', id).one().status === 'sending' ? await this.settle(id, crash) : this.roundOut(id)
    } finally { this.busy.delete('round'); this.cache.clear() }
  }

  // steps 1-4 (see the top of the file): points, budget, eligibility, split; writes the round, its credits and batches in one storage transaction
  async openRound() {
    const now = Date.now(), slot = slots(now, this.roundMs).last
    const rec = (status, x = {}) => {
      this.sql.exec('INSERT INTO rounds (at, slot, status, budget, points, players, excluded, carried, note, done_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
        now, slot, status, Number(x.budget ?? 0n), x.points ?? 0, x.players ?? 0, x.excluded ?? 0, x.carried ?? 0, x.note ?? null, status === 'sending' ? null : now)
      return this.sql.exec('SELECT last_insert_rowid() id').one().id
    }
    // 1) the points earned since the last round, per account (a stable cut: trophies stored after this line wait for the next round)
    const maxId = this.sql.exec('SELECT COALESCE(MAX(rowid), 0) m FROM trophies').one().m
    const pts = this.sql.exec(`SELECT t.platform, t.gkey, a.gamer, a.wallet, SUM(t.points) points FROM trophies t JOIN accounts a ON a.platform = t.platform AND a.gkey = t.gkey
      WHERE t.round_id IS NULL AND t.payable = 1 AND t.rowid <= ? GROUP BY t.platform, t.gkey HAVING SUM(t.points) > 0 ORDER BY t.platform, t.gkey`, maxId).toArray()
    if (!pts.length) return rec('skipped', { note: 'no new points' })
    // 2) the budget: everything in the hot wallet above RESERVE_SOL (no round is open, so nothing in it is owed to anyone)
    const hot = await this.hot()
    const bal = BigInt(await this.c.getBalance(hot.publicKey, 'confirmed'))
    const budget = bal > this.reserve ? bal - this.reserve : 0n
    if (budget < this.minRound) return rec('skipped', { budget, note: 'budget below MIN_ROUND_SOL: the points carry over' })
    // 3) who may be paid: holds MIN_HOLD $VICETRENCH right now (no check without VICETRENCH_MINT); never an executable account
    const wallets = [...new Set(pts.map((r) => r.wallet))]
    let holds = new Map(), minRaw = 0n
    if (this.mint) {
      const mi = await this.mintMeta()
      minRaw = toRaw(this.env.MIN_HOLD || '0', mi.decimals)
      holds = await holdings(this.c, wallets, this.mint, mi.programId, minRaw)
    }
    const infos = await accountsInfo(this.c, wallets)
    const eligible = (r) => (!this.mint || (holds.get(r.wallet) || 0n) >= minRaw) && !infos.get(r.wallet)?.executable
    const out = pts.filter((r) => !eligible(r))
    // 4) the split, per account, rounding down; a wallet not on chain yet that would get less than the rent minimum carries over
    const rentMin = BigInt(await this.c.getMinimumBalanceForRentExemption(0))
    let paid = pts.filter(eligible), total = 0n
    const carried = []
    for (;;) {
      total = paid.reduce((s, r) => s + BigInt(r.points), 0n)
      for (const r of paid) r.lamports = total > 0n ? (budget * BigInt(r.points)) / total : 0n
      const per = new Map()
      for (const r of paid) per.set(r.wallet, (per.get(r.wallet) || 0n) + r.lamports)
      const short = new Set([...per].filter(([w, l]) => !infos.get(w) && l < rentMin).map(([w]) => w))
      if (!short.size) break
      carried.push(...paid.filter((r) => short.has(r.wallet)))
      paid = paid.filter((r) => !short.has(r.wallet))
    }
    // 5) batches: one transfer per wallet, TX_MAX wallets per transaction (a wallet's accounts always share one transaction)
    const payWallets = [...new Set(paid.filter((r) => r.lamports > 0n).map((r) => r.wallet))]
    const batchOf = new Map(payWallets.map((w, i) => [w, Math.floor(i / TX_MAX)]))
    const nb = Math.ceil(payWallets.length / TX_MAX)
    const status = nb ? 'sending' : paid.length ? 'paid' : carried.length ? 'skipped' : 'no eligible wallet'
    const note = carried.length ? `${carried.length} account(s) carry over: a new wallet needs at least ${rentMin} lamports` : null
    let id
    this.ctx.storage.transactionSync(() => {
      id = rec(status, { budget, points: Number(total), players: paid.length, excluded: out.length, carried: carried.length, note })
      const credit = (r, eligibleFlag, carriedFlag, lamports, batch) => this.sql.exec('INSERT INTO credits (round_id, platform, gkey, gamer, wallet, points, hold, eligible, carried, lamports, batch) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
        id, r.platform, r.gkey, r.gamer, r.wallet, r.points, String(holds.get(r.wallet) || 0n), eligibleFlag, carriedFlag, Number(lamports), batch)
      for (const r of paid) credit(r, 1, 0, r.lamports, r.lamports > 0n ? batchOf.get(r.wallet) : null)
      for (const r of out) credit(r, 0, 0, 0n, null)
      for (const r of carried) credit(r, 1, 1, 0n, null)
      for (let i = 0; i < nb; i++) this.sql.exec("INSERT INTO batches (round_id, idx, status) VALUES (?, ?, 'new')", id, i)
      // the paid and the excluded accounts' points are used up by this round; carried ones stay open
      for (const r of [...paid, ...out]) this.sql.exec('UPDATE trophies SET round_id = ? WHERE platform = ? AND gkey = ? AND round_id IS NULL AND payable = 1 AND rowid <= ?', id, r.platform, r.gkey, maxId)
    })
    return id
  }

  // step 5-6: send every batch that has not landed; mark the round paid once none is left
  async settle(id, crash = null) {
    const hot = await this.hot()
    for (const b of this.sql.exec("SELECT * FROM batches WHERE round_id = ? AND status IN ('new', 'sending') ORDER BY idx", id).toArray()) {
      await this.sendBatch(hot, b, crash).catch((e) => {
        this.sql.exec('UPDATE batches SET err = ? WHERE round_id = ? AND idx = ?', String(e.message || e).slice(0, 200), b.round_id, b.idx)
      })
    }
    if (!this.sql.exec("SELECT COUNT(*) n FROM batches WHERE round_id = ? AND status IN ('new', 'sending')", id).one().n) {
      const voids = this.sql.exec("SELECT idx FROM batches WHERE round_id = ? AND status = 'void'", id).toArray()
      this.ctx.storage.transactionSync(() => {
        for (const v of voids) {   // a voided batch paid nothing: its accounts' points go back into the next round
          this.sql.exec(`UPDATE trophies SET round_id = NULL WHERE round_id = ? AND EXISTS (SELECT 1 FROM credits c WHERE c.round_id = ? AND c.batch = ?
            AND c.platform = trophies.platform AND c.gkey = trophies.gkey)`, id, id, v.idx)
          this.sql.exec('UPDATE credits SET carried = 1 WHERE round_id = ? AND batch = ?', id, v.idx)
        }
        this.sql.exec("UPDATE rounds SET status = ?, done_at = ? WHERE id = ? AND status = 'sending'", voids.length ? 'partial' : 'paid', Date.now(), id)
      })
    }
    return this.roundOut(id)
  }

  // where a stored transaction stands: 'ok', 'failed' (landed with an error: nothing moved), 'pending' (may still land), or
  // 'expired' (the FINALIZED chain is past its last valid block height and it is not there: it can never land)
  async batchState(b) {
    const st = await sigState(this.c, b.sig)
    if (st !== 'pending') return st
    const h = await this.c.getBlockHeight('finalized')
    if (h <= b.lvbh) return 'pending'
    const s = await sigStatus(this.c, b.sig)
    return !s ? 'expired' : s.err ? 'failed' : 'ok'   // seen at any level without an error after expiry: counted as paid, never resent
  }

  // pay one batch. Invariant: a new transaction is built only when the stored one is 'failed' or 'expired', so a batch can never be paid twice.
  async sendBatch(hot, b0, crash) {
    const key = [b0.round_id, b0.idx]
    const upd = (sets, ...vals) => this.sql.exec(`UPDATE batches SET ${sets} WHERE round_id = ? AND idx = ?`, ...vals, ...key)
    for (let n = 0; n < 3; n++) {
      const b = this.sql.exec('SELECT * FROM batches WHERE round_id = ? AND idx = ?', ...key).one()
      if (b.sig) {
        const st = await this.batchState(b)
        if (st === 'ok') { upd("status = 'ok', done_at = ?, err = NULL", Date.now()); return 'ok' }
        if (st === 'pending') return 'pending'
        const fails = b.fails + (st === 'failed' ? 1 : 0)
        if (fails >= MAX_FAILS) { upd("status = 'void', fails = ?, done_at = ?", fails, Date.now()); return 'void' }
        upd('sig = NULL, lvbh = NULL, fails = ?', fails)
      }
      const to = this.sql.exec('SELECT wallet, SUM(lamports) l FROM credits WHERE round_id = ? AND batch = ? GROUP BY wallet ORDER BY wallet', ...key).toArray()
      const tx = await transferTx(this.c, hot, to.map((r) => ({ wallet: r.wallet, lamports: BigInt(r.l) })))
      upd("sig = ?, lvbh = ?, status = 'sending', sent_at = ?, tries = tries + 1", tx.sig, tx.lastValidBlockHeight, Date.now())   // stored before it is sent
      if (crash === 'beforeSend') return 'pending'
      let st
      try { st = await sendAndWait(this.c, tx.raw, tx.sig, tx.lastValidBlockHeight) } catch (e) {
        upd('fails = fails + 1, err = ?', String(e.message || e).slice(0, 200))
        return 'pending'   // refused before landing: it is rebuilt once its blockhash has expired
      }
      if (crash === 'afterSend') return 'pending'
      if (st === 'ok') { upd("status = 'ok', done_at = ?, err = NULL", Date.now()); return 'ok' }
      if (st === 'pending') return 'pending'
      // 'failed' or 'expired': the top of the loop reads it again and decides
    }
    return 'pending'
  }

  // ---------------------------------------------------------------- reads
  paidOf(where, ...args) {   // lamports in landed transactions
    return this.sql.exec(`SELECT COALESCE(SUM(c.lamports), 0) l FROM credits c JOIN batches b ON b.round_id = c.round_id AND b.idx = c.batch
      WHERE b.status = 'ok' ${where ? 'AND ' + where : ''}`, ...args).one().l
  }
  openPoints(where, ...args) {   // points not in a round yet
    return this.sql.exec(`SELECT COALESCE(SUM(t.points), 0) p FROM trophies t WHERE t.round_id IS NULL AND t.payable = 1 ${where ? 'AND ' + where : ''}`, ...args).one().p
  }
  async pool() {
    const hot = (await this.hot()).publicKey
    return this.cached('pool', this.test ? 0 : 30000, async () => {
      const b = BigInt(await this.c.getBalance(hot, 'confirmed').catch(() => 0))
      return b > this.reserve ? Number(b - this.reserve) : 0
    })
  }
  async stats() {
    const a = this.sql.exec('SELECT COUNT(*) players, COALESCE(SUM(points), 0) pts FROM accounts').one()
    const t = this.sql.exec('SELECT COUNT(*) n FROM trophies').one().n
    return {
      players: a.players, pointsTotal: a.pts, pointsThisRound: this.openPoints(), trophies: t, paidTotalLamports: this.paidOf(),
      rounds: this.sql.exec("SELECT COUNT(*) n FROM rounds WHERE status IN ('paid', 'partial')").one().n,
      poolLamports: await this.pool(), nextRoundAt: slots(Date.now(), this.roundMs).next,
      hot: (await this.hot()).publicKey.toBase58(), mint: this.mint, minHold: +(this.env.MIN_HOLD || 0), mock: isMock('psn', this.env) || isMock('xbox', this.env),
    }
  }
  row(a) {
    return {
      platform: a.platform, gamer: a.gamer, avatar: a.avatar || '', points: a.points,
      trophies: { bronze: a.n_bronze, silver: a.n_silver, gold: a.n_gold, platinum: a.n_platinum },
      paidLamports: this.paidOf('c.platform = ? AND c.gkey = ?', a.platform, a.gkey),
      lastTrophy: a.last_name ? { name: a.last_name, grade: a.last_grade, at: a.last_at } : null,
      ...(a.mock ? { mock: true } : {}),
    }
  }
  board(limit, platform) {
    const n = Math.max(1, Math.min(200, +limit || 50))
    const rows = PLATFORMS.includes(platform)
      ? this.sql.exec('SELECT * FROM accounts WHERE platform = ? ORDER BY points DESC, linked_at ASC LIMIT ?', platform, n).toArray()
      : this.sql.exec('SELECT * FROM accounts ORDER BY points DESC, linked_at ASC LIMIT ?', n).toArray()
    return { rows: rows.map((a, i) => ({ rank: i + 1, ...this.row(a) })) }
  }
  rankOf(a) { return this.sql.exec('SELECT COUNT(*) n FROM accounts WHERE points > ? OR (points = ? AND linked_at < ?)', a.points, a.points, a.linked_at).one().n + 1 }
  player(platform, gamer) {
    const a = this.acct(platform, keyOf(gamer))
    if (!a) throw new Error('no linked account with that name')
    const trophies = this.sql.exec('SELECT name, grade, at, points, rarity, gamerscore, mock FROM trophies WHERE platform = ? AND gkey = ? ORDER BY at DESC LIMIT 500', platform, a.gkey).toArray()
      .map((t) => ({ name: t.name, grade: t.grade, at: t.at, points: t.points, rarity: t.rarity, ...(platform === 'xbox' ? { gamerscore: t.gamerscore } : {}), ...(t.mock ? { mock: true } : {}) }))
    return {
      platform, gamer: a.gamer, avatar: a.avatar || '', points: a.points, rank: this.rankOf(a),
      pointsThisRound: this.openPoints('t.platform = ? AND t.gkey = ?', platform, a.gkey), paidLamports: this.paidOf('c.platform = ? AND c.gkey = ?', platform, a.gkey), trophies,
      counts: { bronze: a.n_bronze, silver: a.n_silver, gold: a.n_gold, platinum: a.n_platinum }, linkedAt: a.linked_at, ...(a.mock ? { mock: true } : {}),
    }
  }
  // pay a friend by gamertag: the wallet linked to it (public anyway: every payout lists it)
  resolve(platform, gamer) {
    const a = this.acct(platform, keyOf(gamer))
    return a ? { platform, gamer: a.gamer, wallet: a.wallet, avatar: a.avatar || '', ...(a.mock ? { mock: true } : {}) } : null
  }
  feed() {
    return this.sql.exec(`SELECT t.platform, a.gamer, t.name, t.grade, t.points, t.at, t.mock FROM trophies t JOIN accounts a ON a.platform = t.platform AND a.gkey = t.gkey
      ORDER BY t.at DESC LIMIT 30`).toArray().map((t) => ({ platform: t.platform, gamer: t.gamer, name: t.name, grade: t.grade, points: t.points, at: t.at, ...(t.mock ? { mock: true } : {}) }))
  }
  // one round as /payouts shows it: only transactions that landed are listed under txs (with what each recipient got in it)
  roundOut(id) {
    const r = this.sql.exec('SELECT * FROM rounds WHERE id = ?', id).toArray()[0]
    if (!r) return null
    const cr = this.sql.exec('SELECT * FROM credits WHERE round_id = ? ORDER BY wallet, platform', id).toArray()
    const bs = this.sql.exec('SELECT * FROM batches WHERE round_id = ? ORDER BY idx', id).toArray()
    const txs = bs.filter((b) => b.status === 'ok').map((b) => ({
      sig: b.sig,
      recipients: cr.filter((c) => c.batch === b.idx && c.lamports > 0).map((c) => ({ wallet: c.wallet, platform: c.platform, gamer: c.gamer, points: c.points, lamports: c.lamports })),
    }))
    const open = bs.filter((b) => b.status === 'new' || b.status === 'sending')
    return {
      round: r.id, at: r.at, status: r.status, budgetLamports: r.budget, paidLamports: txs.reduce((s, t) => s + t.recipients.reduce((x, c) => x + c.lamports, 0), 0),
      points: r.points, players: r.players, excluded: r.excluded, carried: r.carried, note: r.note, txs,
      ...(open.length ? { pending: open.map((b) => b.sig).filter(Boolean) } : {}),
      ...(bs.some((b) => b.status === 'void') ? { voided: bs.filter((b) => b.status === 'void').length } : {}),
      excludedAccounts: cr.filter((c) => !c.eligible).map((c) => ({ wallet: c.wallet, platform: c.platform, gamer: c.gamer, points: c.points, hold: this.mint ? ui(c.hold, this.decimals) : null })),
    }
  }
  payouts() { return this.sql.exec('SELECT id FROM rounds ORDER BY id DESC LIMIT 50').toArray().map((r) => this.roundOut(r.id)) }
  async me(wallet) {
    const w = pk(wallet)
    const accts = this.sql.exec('SELECT * FROM accounts WHERE wallet = ? ORDER BY platform', w).toArray()
    let hold = null, eligible = accts.length > 0
    if (this.mint) {
      const h = await this.cached('me:' + w, this.test ? 0 : 20000, async () => {
        const mi = await this.mintMeta()
        const minRaw = toRaw(this.env.MIN_HOLD || '0', mi.decimals)
        const raw = (await holdings(this.c, [w], this.mint, mi.programId, minRaw)).get(w) || 0n
        return { hold: ui(raw, mi.decimals), eligible: raw >= minRaw }
      }).catch(() => null)
      if (h) { hold = h.hold; eligible = eligible && h.eligible } else eligible = false   // eligible = has a linked account and holds MIN_HOLD now
    }
    const list = accts.map((a) => ({
      platform: a.platform, gamer: a.gamer, avatar: a.avatar || '', points: a.points, pointsThisRound: this.openPoints('t.platform = ? AND t.gkey = ?', a.platform, a.gkey),
      paidLamports: this.paidOf('c.platform = ? AND c.gkey = ?', a.platform, a.gkey), rank: this.rankOf(a), linkedAt: a.linked_at, ...(a.mock ? { mock: true } : {}),
    }))
    return {
      accounts: list, points: list.reduce((s, a) => s + a.points, 0), pointsThisRound: list.reduce((s, a) => s + a.pointsThisRound, 0),
      paidLamports: this.paidOf('c.wallet = ?', w), eligible, hold, minHold: this.mint ? +(this.env.MIN_HOLD || 0) : 0, nextRoundAt: slots(Date.now(), this.roundMs).next,
    }
  }
  async state() {
    const hot = (await this.hot()).publicKey
    const bal = await this.c.getBalance(hot, 'confirmed').catch(() => null)
    return {
      hot: hot.toBase58(), lamports: bal, reserveLamports: Number(this.reserve), minRoundLamports: Number(this.minRound),
      lastSlot: +this.kv.get('round:slot'), nextAlarm: await this.ctx.storage.getAlarm(),
      open: this.sql.exec("SELECT r.id, r.at, b.idx, b.sig, b.status, b.tries, b.fails, b.err FROM rounds r JOIN batches b ON b.round_id = r.id WHERE r.status = 'sending' ORDER BY r.id, b.idx").toArray(),
      failing: this.sql.exec('SELECT platform, gamer, fails, last_err, next_poll FROM accounts WHERE fails > 0 ORDER BY fails DESC LIMIT 50').toArray(),
    }
  }

  // ---------------------------------------------------------------- the clock: polling every POLL_SECS (30 min), a round every ROUND_MINS (6 h)
  async wake(ms) { const at = await this.ctx.storage.getAlarm(); if (!at || at > Date.now() + ms) await this.ctx.storage.setAlarm(Date.now() + Math.max(1000, ms)) }
  async schedule(soon) {
    if (this.test) return
    const now = Date.now()
    const due = this.sql.exec('SELECT MIN(next_poll) t FROM accounts').one().t
    const at = Math.min(soon ?? Infinity, due ?? Infinity, slots(now, this.roundMs).next + 5000, now + HOUR)
    await this.ctx.storage.setAlarm(Math.max(now + 2000, at))
  }
  async alarm() {
    if (this.test) return
    let soon
    try {
      const r = await this.poll(false)
      if (r.polled >= BATCH) soon = Date.now() + 5000   // more accounts are due: next batch shortly
    } catch {}
    const slot = slots(Date.now(), this.roundMs).last
    const open = this.sql.exec("SELECT 1 FROM rounds WHERE status = 'sending'").toArray().length > 0
    if (open || +this.kv.get('round:slot') < slot) {
      try {
        const r = await this.round()
        if (!r.resumed) this.kv.set('round:slot', slot)
        if (r.status === 'sending' || r.resumed) soon = Math.min(soon ?? Infinity, Date.now() + 20000)   // settle it / start the due round shortly
      } catch { soon = Math.min(soon ?? Infinity, Date.now() + 5 * MIN) }
    }
    await this.schedule(soon)
  }
}
