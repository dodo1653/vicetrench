// End to end on a local validator + `wrangler dev` in TEST mode (mock providers, MOCK_STEP_SECS=1, MIN_HOLD=1000, default
// ROUND_MINS / RESERVE_SOL 0.05 / MIN_ROUND_SOL 0.01): link flow (wrong signature, wrong code, a name without the code, one account
// per wallet and platform), /resolve, trophies arrive and points add up, a round under MIN_ROUND_SOL is skipped and its points carry,
// a round pays SOL pro rata to eligible wallets (exact lamports) with a wallet under MIN_HOLD excluded, a worker that dies after
// sending or before sending never pays twice, and proof/verify.py passes on every round produced (and fails on a tampered file).
//
// Run (Windows paths shown; CI uses the same steps):
//   solana-test-validator --reset --quiet --ledger <tmp>/ledger     (Windows: add --log --ticks-per-slot 128 --mint <payer pubkey>, PAYER_KEYPAIR below, SKIP_EXPIRY=1)
//   RPC=http://127.0.0.1:8899 MASTER=ci-vicetrench-master node test/setup.mjs                   → prints the test mint
//   npx wrangler dev --port 8787 --var TEST:1 --var MASTER:ci-vicetrench-master --var RPC_URL:http://127.0.0.1:8899 \
//     --var VICETRENCH_MINT:<mint> --var MIN_HOLD:1000 --var MOCK_STEP_SECS:1
//   RPC=http://127.0.0.1:8899 API=http://127.0.0.1:8787 node test/e2e.mjs                      (PYTHON=python3 if needed)
import { Connection, Keypair, Transaction, SystemProgram, PublicKey } from '@solana/web3.js'
import { getAssociatedTokenAddressSync, createAssociatedTokenAccountIdempotentInstruction, createMintToInstruction, mintTo, createInitializeAccountInstruction, getAccountLenForMint, getMint, TOKEN_2022_PROGRAM_ID } from '@solana/spl-token'
import { readFileSync, writeFileSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import nacl from 'tweetnacl'
import bs58 from 'bs58'

const RPC = process.env.RPC || 'http://127.0.0.1:8899'
const API = process.env.API || 'http://127.0.0.1:8787'
const PY = process.env.PYTHON || 'python'
const VERIFY = fileURLToPath(new URL('../../proof/verify.py', import.meta.url))
const S = JSON.parse(readFileSync(process.env.STATE || '.e2e-state.json', 'utf8'))
const c = new Connection(RPC, 'confirmed')
const payer = Keypair.fromSecretKey(Uint8Array.from(S.payer))
const mint = new PublicKey(S.mint), programId = new PublicKey(S.program), DEC = S.decimals, U = 10n ** BigInt(DEC)
const HOT = new PublicKey(S.hot), RESERVE = 50_000_000n, LAMP = 1_000_000_000n
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

let pass = 0, fail = 0
function ok(cond, what, extra) { if (cond) { pass++; console.log('  ok', what) } else { fail++; console.log('  FAIL', what, extra !== undefined ? JSON.stringify(extra) : '') } }
async function api(path, body) {
  const r = await fetch(API + path, body ? { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) } : {})
  return { status: r.status, j: await r.json().catch(() => ({})) }
}
const sign = (kp, msg) => bs58.encode(nacl.sign.detached(new TextEncoder().encode(msg), kp.secretKey))
const bal = async (pk) => BigInt(await c.getBalance(pk, 'confirmed'))
async function fund(lamports) {
  const tx = new Transaction().add(SystemProgram.transfer({ fromPubkey: payer.publicKey, toPubkey: HOT, lamports }))
  const sig = await c.sendTransaction(tx, [payer], { preflightCommitment: 'confirmed' })
  await c.confirmTransaction(sig, 'confirmed')
}
async function hold(owner, n) {   // open the owner's associated account (if needed) and mint n whole tokens to it, in one transaction
  const ata = getAssociatedTokenAddressSync(mint, owner, false, programId)
  const tx = new Transaction().add(createAssociatedTokenAccountIdempotentInstruction(payer.publicKey, ata, owner, mint, programId),
    createMintToInstruction(mint, ata, payer.publicKey, BigInt(n) * U, [], programId))
  await c.confirmTransaction(await c.sendTransaction(tx, [payer], { preflightCommitment: 'confirmed' }), 'confirmed')
}
// the points rules, written out again on purpose (not imported from the press)
const GR = ['bronze', 'silver', 'gold', 'platinum']
const W = { bronze: 15, silver: 30, gold: 90, platinum: 300 }
const pointsOf = (platform, t) => { const base = platform === 'xbox' ? Math.round(t.gamerscore * 1.5) : W[t.grade]; return t.rarity != null && t.rarity < 5 ? base * 2 : base }
const share = (budget, p, total) => (budget * BigInt(p)) / BigInt(total)
const openPoints = async (kp) => (await api('/me?wallet=' + kp.publicKey.toBase58())).j.accounts.map((a) => a.pointsThisRound)

async function link(kp, platform, gamer) {
  const s = await api('/link/start', { platform, gamer, wallet: kp.publicKey.toBase58() })
  if (s.status !== 200) return { start: s }
  const ch = await api('/link/check', { platform, gamer, wallet: kp.publicKey.toBase58(), signature: sign(kp, s.j.message) })
  return { start: s, check: ch }
}

console.log('stats')
let st = await api('/stats')
ok(st.status === 200 && st.j.mock === true && st.j.mint === S.mint && st.j.hot === S.hot && st.j.minHold === 1000, 'stats: mock, mint, hot wallet, minHold', st.j)
for (const k of ['players', 'pointsTotal', 'trophies', 'paidTotalLamports', 'rounds', 'poolLamports', 'nextRoundAt', 'hot', 'mint', 'minHold', 'mock']) ok(k in st.j, 'stats has ' + k)
ok(st.j.nextRoundAt % (360 * 60000) === 0 && st.j.nextRoundAt > Date.now() && st.j.nextRoundAt <= Date.now() + 360 * 60000, 'next round on a 6 h UTC boundary', st.j.nextRoundAt)
ok(st.j.poolLamports === 5_000_000, 'pool = hot balance - RESERVE_SOL (0.055 - 0.05 SOL)', st.j.poolLamports)

const A = Keypair.generate(), B = Keypair.generate(), C = Keypair.generate(), E = Keypair.generate()

console.log('linking')
const sA = await api('/link/start', { platform: 'psn', gamer: 'testAlpha', wallet: A.publicKey.toBase58() })
ok(sA.status === 200 && /^VT-[2-9A-HJ-NP-Z]{4}$/.test(sA.j.code) && sA.j.message === `Vicetrench link\npsn:testAlpha\n${sA.j.code}` && sA.j.expiresAt > Date.now() + 29 * 60000, 'start: a VT- code, the message to sign, 30 min', sA.j)
let r = await api('/link/check', { platform: 'psn', gamer: 'testAlpha', wallet: A.publicKey.toBase58(), signature: sign(E, sA.j.message) })
ok(r.status === 400 && /signature/.test(r.j.error), 'check: a signature from another wallet is refused', r.j)
r = await api('/link/check', { platform: 'psn', gamer: 'testAlpha', wallet: A.publicKey.toBase58(), signature: sign(A, sA.j.message.replace(sA.j.code, 'VT-2222')) })
ok(r.status === 400 && /signature/.test(r.j.error), 'check: a signature over another code is refused', r.j)
await api('/test/bio', { platform: 'psn', gamer: 'testAlpha', bio: 'my code is VT-ZZZZ' })
r = await api('/link/check', { platform: 'psn', gamer: 'testAlpha', wallet: A.publicKey.toBase58(), signature: sign(A, sA.j.message) })
ok(r.status === 400 && /is not in your About me/.test(r.j.error), 'check: a profile with the wrong code is refused', r.j)
await api('/test/bio', { platform: 'psn', gamer: 'testAlpha', bio: null })
r = await api('/link/check', { platform: 'psn', gamer: 'testAlpha', wallet: A.publicKey.toBase58(), signature: sign(A, sA.j.message) })
ok(r.status === 200 && r.j.linked === true && r.j.mock === true && r.j.gamer === 'testAlpha', 'check: the right code + signature links', r.j)
r = await link(E, 'psn', 'bob')
ok(r.start.status === 200 && r.check.status === 400 && /not in your About me/.test(r.check.j.error), 'a name without the code in its bio is refused', r.check?.j)
r = await api('/link/start', { platform: 'psn', gamer: 'TESTALPHA', wallet: B.publicKey.toBase58() })
ok(r.status === 400 && /another wallet/.test(r.j.error), 'an account linked to one wallet cannot be linked to another', r.j)
r = await api('/link/start', { platform: 'psn', gamer: 'testAlpha2', wallet: A.publicKey.toBase58() })
ok(r.status === 400 && /already has/.test(r.j.error), 'one PlayStation account per wallet', r.j)
r = await api('/link/start', { platform: 'psn', gamer: 'x', wallet: A.publicKey.toBase58() })
ok(r.status === 400, 'a bad name is refused', r.j)
r = await api('/link/start', { platform: 'steam', gamer: 'testAlpha', wallet: A.publicKey.toBase58() })
ok(r.status === 400, 'an unknown platform is refused', r.j)
r = await api('/link/start', { platform: 'psn', gamer: 'testAlpha3', wallet: 'not-a-wallet' })
ok(r.status === 400 && /Solana wallet/.test(r.j.error), 'a bad wallet address is refused', r.j)
r = await link(B, 'xbox', 'testBravo')
ok(r.check?.status === 200 && r.check.j.linked, 'xbox link', r.check?.j)
r = await link(C, 'psn', 'testCharlie')
ok(r.check?.status === 200 && r.check.j.linked, 'a third player links', r.check?.j)
r = await link(C, 'xbox', 'testCharlieX')
ok(r.check?.status === 200 && r.check.j.linked, 'the same wallet links an Xbox account too', r.check?.j)
r = await api('/link/start', { platform: 'xbox', gamer: 'testCharlieY', wallet: C.publicKey.toBase58() })
ok(r.status === 400 && /already has/.test(r.j.error), 'one Xbox account per wallet', r.j)
const tLinked = Date.now()
r = await api('/link/check', { platform: 'xbox', gamer: 'testBravo', wallet: B.publicKey.toBase58(), signature: 'x' })
ok(r.status === 400, 'a used code cannot be checked again', r.j)

console.log('resolve (pay a friend by gamertag)')
r = await api('/resolve/psn/TESTALPHA')
ok(r.status === 200 && r.j.platform === 'psn' && r.j.gamer === 'testAlpha' && r.j.wallet === A.publicKey.toBase58() && !!r.j.avatar, '/resolve: case-insensitive gamer → wallet + avatar', r.j)
r = await api('/resolve/xbox/testBravo')
ok(r.status === 200 && r.j.wallet === B.publicKey.toBase58(), '/resolve xbox', r.j)
r = await api('/resolve/psn/bob')
ok(r.status === 404 && r.j.error === 'not linked', '/resolve: a gamer with no linked wallet is 404 not linked', r)
r = await api('/resolve/xbox/testAlpha')
ok(r.status === 404, '/resolve is per platform', r)

console.log('holdings: A 5,000, B 2,000 in a non-associated account, C 10 (below MIN_HOLD 1,000)')
await hold(A.publicKey, 5000)
const other = Keypair.generate()
const len = getAccountLenForMint(await getMint(c, mint, 'confirmed', programId))
await c.sendTransaction(new Transaction().add(
  SystemProgram.createAccount({ fromPubkey: payer.publicKey, newAccountPubkey: other.publicKey, space: len, lamports: await c.getMinimumBalanceForRentExemption(len), programId }),
  createInitializeAccountInstruction(other.publicKey, mint, B.publicKey, programId)), [payer, other], { preflightCommitment: 'confirmed' }).then((s) => c.confirmTransaction(s, 'confirmed'))
await mintTo(c, payer, mint, other.publicKey, payer, 2000n * U, [], { commitment: 'confirmed' }, programId)
await hold(C.publicKey, 10)
let me = await api('/me?wallet=' + A.publicKey.toBase58())
ok(me.j.eligible === true && me.j.hold === 5000 && me.j.accounts.length === 1 && me.j.accounts[0].gamer === 'testAlpha', '/me A: eligible, holds 5,000', me.j)
me = await api('/me?wallet=' + B.publicKey.toBase58())
ok(me.j.eligible === true && me.j.hold === 2000, '/me B: eligible through a non-associated account', me.j)
me = await api('/me?wallet=' + C.publicKey.toBase58())
ok(me.j.eligible === false && me.j.hold === 10, '/me C: not eligible', me.j)

console.log('trophies')
await sleep(4500)
r = await api('/test/tick')
ok(r.status === 200 && r.j.polled === 4 && r.j.failed === 0, 'poll', r.j)
let pA = await api('/player/psn/testAlpha')
const early = pA.j.trophies?.length || 0
ok(early >= 2 && early < 24, `trophies arrive over time (${early} after ~4 s)`, pA.j)
await sleep(Math.max(0, tLinked + 26000 - Date.now()))
await api('/test/tick'); r = await api('/test/tick')
ok(r.j.added === 0, 'polling again stores nothing twice', r.j)
const players = {}
for (const [pl, g] of [['psn', 'testAlpha'], ['xbox', 'testBravo'], ['psn', 'testCharlie'], ['xbox', 'testCharlieX']]) {
  const p = (await api(`/player/${pl}/${g}`)).j
  players[g] = p
  const names = new Set(p.trophies.map((t) => t.name))
  ok(p.trophies.length === 24 && names.size === 24, `${g}: the full stream, each trophy once`, p.trophies.length)
  ok(p.trophies.every((t) => t.points === pointsOf(pl, t) && t.mock === true && t.at >= p.linkedAt), `${g}: each trophy's points follow the rules`, p.trophies.slice(0, 3))
  ok(p.points === p.trophies.reduce((s, t) => s + t.points, 0) && p.pointsThisRound === p.points, `${g}: points add up (${p.points}), all of them open this round`)
  ok(p.counts && GR.every((k) => p.counts[k] === p.trophies.filter((t) => t.grade === k).length), `${g}: counts by grade`, p.counts)
}
ok(players.testAlpha.points === 1725, 'PlayStation full stream = 1725 points (bronze 15, silver 30, gold 90, platinum 300, x2 under 5%)', players.testAlpha.points)
ok(players.testBravo.points === 1685, 'Xbox full stream = 1685 points (gamerscore x 1.5, x2 under 5%)', players.testBravo.points)
const plat = players.testAlpha.trophies.find((t) => t.grade === 'platinum')
ok(plat && plat.points === 600 && plat.rarity < 5, 'a rare platinum is worth 600', plat)
const board = (await api('/board?limit=50')).j
ok(board.rows.length === 4 && board.rows.map((x) => x.gamer).join() === 'testAlpha,testCharlie,testBravo,testCharlieX' && board.rows.map((x) => x.rank).join() === '1,2,3,4', 'board by points, ties by link time', board.rows.map((x) => [x.gamer, x.points]))
const b0 = board.rows[0]
ok(b0.trophies.bronze + b0.trophies.silver + b0.trophies.gold + b0.trophies.platinum === 24 && b0.trophies.platinum === 1 && b0.lastTrophy?.name === 'Legend of the Keys' && b0.avatar && b0.paidLamports === 0, 'board row shape', b0)
const bx = (await api('/board?platform=xbox')).j
ok(bx.rows.length === 2 && bx.rows[0].gamer === 'testBravo' && bx.rows[0].rank === 1 && bx.rows.every((x) => x.platform === 'xbox'), 'board filtered by platform', bx)
const feed = (await api('/feed')).j
ok(Array.isArray(feed) && feed.length === 30 && feed.every((f, i) => !i || feed[i - 1].at >= f.at) && ['platform', 'gamer', 'name', 'grade', 'points', 'at'].every((k) => k in feed[0]), 'feed: last 30 unlocks, newest first', feed[0])
st = (await api('/stats')).j
ok(st.players === 4 && st.trophies === 96 && st.pointsTotal === 1725 * 2 + 1685 * 2 && st.pointsThisRound === st.pointsTotal, 'stats add up', st)
ok(players.testAlpha.rank === 1 && players.testBravo.rank === 3, 'player rank')

console.log('round 1: budget under MIN_ROUND_SOL')
r = await api('/test/round')
ok(r.status === 200 && r.j.status === 'skipped' && /MIN_ROUND_SOL/.test(r.j.note) && r.j.budgetLamports === 5_000_000 && r.j.txs.length === 0 && r.j.paidLamports === 0, 'skipped: 0.005 SOL is under 0.01', r.j)
const round1 = r.j.round
ok((await openPoints(A))[0] === 1725 && (await api('/stats')).j.pointsThisRound === 6820, 'the points carry over to the next round')
ok((await bal(HOT)) === 55_000_000n, 'nothing left the hot wallet')

console.log('round 2: pays SOL pro rata to eligible wallets')
await fund(LAMP)
const hot2 = await bal(HOT), budget2 = hot2 - RESERVE
const cBefore = await bal(C.publicKey)
r = await api('/test/round')
const R2 = r.j
ok(r.status === 200 && R2.status === 'paid' && R2.round === round1 + 1 && R2.players === 2 && R2.excluded === 2 && R2.points === 1725 + 1685, 'paid: A + B eligible, C (two accounts, holds 10) excluded', R2)
ok(R2.budgetLamports === Number(budget2), `budget = hot balance - RESERVE_SOL (${budget2})`, R2.budgetLamports)
const expA = share(budget2, 1725, 3410), expB = share(budget2, 1685, 3410)
ok((await bal(A.publicKey)) === expA, `A got exactly floor(budget x 1725 / 3410) = ${expA} lamports`)
ok((await bal(B.publicKey)) === expB, `B got exactly floor(budget x 1685 / 3410) = ${expB} lamports`)
ok((await bal(C.publicKey)) === cBefore, 'C got nothing')
ok(R2.txs.length === 1 && R2.txs[0].recipients.length === 2 && R2.paidLamports === Number(expA + expB), 'one transaction, two recipients, paidLamports adds up', R2.txs)
const recA = R2.txs[0].recipients.find((x) => x.gamer === 'testAlpha')
ok(recA && recA.wallet === A.publicKey.toBase58() && recA.platform === 'psn' && recA.lamports === Number(expA) && recA.points === 1725, 'recipient row: wallet, platform, gamer, points, lamports', recA)
ok(R2.excludedAccounts.length === 2 && R2.excludedAccounts.every((x) => x.wallet === C.publicKey.toBase58() && x.hold === 10), 'excluded accounts listed with their hold', R2.excludedAccounts)
const tx2 = await c.getTransaction(R2.txs[0].sig, { commitment: 'confirmed', maxSupportedTransactionVersion: 0 })
ok((await bal(HOT)) === hot2 - expA - expB - BigInt(tx2.meta.fee), 'the hot wallet kept the reserve + the rounding dust, minus the network fee')
const listed = (await api('/payouts')).j
ok(Array.isArray(listed) && listed[0].round === R2.round && listed[1].round === round1 && JSON.stringify(listed[0]) === JSON.stringify(R2), '/payouts: newest first, same as the round', listed.map((x) => x.round))
r = await api('/payouts/' + R2.round)
ok(r.status === 200 && JSON.stringify(r.j) === JSON.stringify(R2), '/payouts/:round')
ok((await api('/payouts/9999')).status === 404, '/payouts/:round 404 for an unknown round')
me = (await api('/me?wallet=' + A.publicKey.toBase58())).j
ok(me.paidLamports === Number(expA) && me.pointsThisRound === 0 && me.points === 1725, '/me A: paid total, nothing open', me)
me = (await api('/me?wallet=' + C.publicKey.toBase58())).j
ok(me.paidLamports === 0 && me.pointsThisRound === 0 && me.accounts.length === 2 && me.points === 1725 + 1685, '/me C: the excluded points are dropped, not carried', me)
ok((await api('/player/psn/testAlpha')).j.paidLamports === Number(expA), 'player paidLamports')
st = (await api('/stats')).j
ok(st.paidTotalLamports === Number(expA + expB) && st.rounds === 1 && st.pointsThisRound === 0, 'stats: paid total, one paid round', st)

console.log('round 3: nothing new')
r = await api('/test/round')
ok(r.j.status === 'skipped' && r.j.note === 'no new points' && r.j.txs.length === 0, 'skipped: no new points', r.j)

console.log('a worker that dies after sending: the next run finds the transaction and does not send again')
const D = Keypair.generate(), F = Keypair.generate()
await hold(D.publicKey, 1000); await hold(F.publicKey, 1000)   // exactly MIN_HOLD: eligible
ok((await link(D, 'psn', 'testDelta')).check?.j.linked && (await link(F, 'xbox', 'testFox')).check?.j.linked, 'two more players link')
await sleep(5000); await api('/test/tick')
await fund(LAMP / 2n)
const [pD] = await openPoints(D), [pF] = await openPoints(F)
ok(pD > 0 && pF > 0 && (await api('/stats')).j.pointsThisRound === pD + pF, `open points D ${pD}, F ${pF}`)
let budget = (await bal(HOT)) - RESERVE
let expD = share(budget, pD, pD + pF), expF = share(budget, pF, pD + pF)
r = await api('/test/round', { crash: 'afterSend' })
ok(r.j.status === 'sending' && r.j.pending?.length === 1 && r.j.txs.length === 0, 'crash after send: the round is still sending', r.j)
const landedSig = r.j.pending[0], round4 = r.j.round
ok((await bal(D.publicKey)) === expD, 'the transaction did land')
r = await api('/test/round')
ok(r.j.resumed === true && r.j.round === round4 && r.j.status === 'paid' && r.j.txs.length === 1 && r.j.txs[0].sig === landedSig, 'the next run marks it paid with the same signature', r.j)
ok((await bal(D.publicKey)) === expD && (await bal(F.publicKey)) === expF, `D and F paid exactly once (${expD}, ${expF})`)

console.log('a worker that dies before sending: nothing is rebuilt until the stored transaction has expired')
const G = Keypair.generate()
await hold(G.publicKey, 5000)
ok((await link(G, 'psn', 'testGolf')).check?.j.linked, 'another player links')
await sleep(4000); await api('/test/tick')
await fund(LAMP * 3n / 10n)
const open = { D: (await openPoints(D))[0], F: (await openPoints(F))[0], G: (await openPoints(G))[0] }
const total = open.D + open.F + open.G
ok(open.G > 0 && (await api('/stats')).j.pointsThisRound === total, 'open points', open)
budget = (await bal(HOT)) - RESERVE
const before = { D: await bal(D.publicKey), F: await bal(F.publicKey), G: await bal(G.publicKey) }
const exp = Object.fromEntries(Object.entries(open).map(([k, p]) => [k, share(budget, p, total)]))
r = await api('/test/round', { crash: 'beforeSend' })
ok(r.j.status === 'sending' && r.j.pending?.length === 1, 'crash before send: the round is still sending', r.j)
const firstSig = r.j.pending[0], round5 = r.j.round
ok((await bal(G.publicKey)) === 0n, 'nothing was sent')
r = await api('/test/round')
ok(r.j.resumed === true && r.j.round === round5 && r.j.status === 'sending' && r.j.pending[0] === firstSig, 'while its blockhash lives, the stored transaction is kept (no new round, no new transaction)', r.j)

// proof/verify.py on the rounds so far, read back from the chain (finalized), then on tampered copies that must fail
function verify(file, ...args) {
  const v = spawnSync(PY, [VERIFY, '--file', file, '--rpc', RPC, ...args], { encoding: 'utf8' })
  return { status: v.status, out: (v.stdout || '') + (v.stderr || '') }
}
async function verifyAll(n) {
  const rounds = (await api('/payouts')).j
  writeFileSync('.e2e-rounds.json', JSON.stringify(rounds, null, 1))
  const v = verify('.e2e-rounds.json', '--hot', S.hot, '--wait', '90')
  console.log(v.out.trim().split('\n').map((l) => '    | ' + l).join('\n'))
  ok(v.status === 0 && /ALL PASS/.test(v.out), `verify.py --file: all ${rounds.length} rounds pass on chain (finalized)`, v.out.slice(-300))
  ok(rounds.length === n && (v.out.match(/  PASS/g) || []).length === n, `a PASS line for each of the ${n} rounds`)
  return rounds
}
console.log('proof/verify.py')
const rounds = await verifyAll(5)
const bad = JSON.parse(JSON.stringify(rounds)), bR = bad.find((x) => x.round === R2.round)
bR.txs[0].recipients[0].lamports += 1; bR.paidLamports += 1
writeFileSync('.e2e-rounds.json', JSON.stringify(bad))
let v = verify('.e2e-rounds.json', '--hot', S.hot)
ok(v.status === 1 && /FAIL/.test(v.out) && /went up/.test(v.out), 'verify.py fails a tampered amount', v.out.slice(-400))
writeFileSync('.e2e-rounds.json', JSON.stringify({ hot: Keypair.generate().publicKey.toBase58(), rounds }))
v = verify('.e2e-rounds.json')
ok(v.status === 1 && /not the hot wallet/.test(v.out), 'verify.py fails another hot wallet', v.out.slice(-300))
const dup = JSON.parse(JSON.stringify(rounds)), d4 = dup.find((x) => x.round === round4)
d4.txs.push(R2.txs[0]); d4.paidLamports += R2.paidLamports
writeFileSync('.e2e-rounds.json', JSON.stringify(dup))
v = verify('.e2e-rounds.json', '--hot', S.hot)
ok(v.status === 1 && /listed twice/.test(v.out), 'verify.py fails a transaction counted in two rounds', v.out.slice(-300))

// the stored transaction of round 5 expires (150 blocks + finalization, ~80 s at 400 ms slots), then a new one pays it exactly once.
// SKIP_EXPIRY=1 skips this part: solana-test-validator on Windows stops at its first snapshot (slot 100: it needs symlink rights).
if (process.env.SKIP_EXPIRY === '1') console.log('expiry: SKIPPED (SKIP_EXPIRY=1)')
else {
  console.log('expiry: the stored transaction expires, a new one pays round 5')
  const t0 = Date.now()
  while (Date.now() - t0 < 240000 && r.j.status === 'sending') { await sleep(5000); r = await api('/test/round') }
  ok(r.j.status === 'paid' && r.j.round === round5 && r.j.txs.length === 1 && r.j.txs[0].sig !== firstSig, `after it expired a new transaction paid the round (${Math.round((Date.now() - t0) / 1000)} s)`, r.j)
  ok((await c.getSignatureStatus(firstSig, { searchTransactionHistory: true })).value === null, 'the first transaction never landed')
  ok((await bal(D.publicKey)) - before.D === exp.D && (await bal(F.publicKey)) - before.F === exp.F && (await bal(G.publicKey)) - before.G === exp.G, 'D, F and G paid exactly once', exp)
  r = await api('/test/round')
  ok(r.j.status === 'skipped' && !r.j.resumed, 'the next round starts fresh')
  st = (await api('/stats')).j
  ok(st.rounds === 3 && st.paidTotalLamports === Number(expA + expB + expD + expF + exp.D + exp.F + exp.G), 'stats: three paid rounds, the total adds up', st)
  await verifyAll(6)
}

console.log(`\n${pass} passed, ${fail} failed (${programId.equals(TOKEN_2022_PROGRAM_ID) ? 'Token-2022' : 'SPL Token'}${process.env.SKIP_EXPIRY === '1' ? ', expiry step skipped' : ''})`)
process.exit(fail ? 1 : 0)
