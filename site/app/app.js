// Vicetrench phone: a Solana wallet that lives in this browser, plus five apps (Wallet, Missions, Pay, Launch, Proof).
// The press (VP.press) runs the GTA VI trophy rounds and the gamertag lookup; pump.fun launches go through the shared launcher.
;(function () {
  const VP = window.VP || {}, $ = (i) => document.getElementById(i), W = window.W3
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c])
  const short = (a) => (a ? a.slice(0, 4) + '…' + a.slice(-4) : '—')
  const sol = (l) => (l / 1e9).toLocaleString('en-US', { maximumFractionDigits: l < 1e7 ? 5 : 3 })
  const conn = new W.Connection(VP.rpc || 'https://solana-rpc.publicnode.com', 'confirmed')
  function toast(t) { const e = $('toast'); e.textContent = t; e.classList.add('on'); clearTimeout(toast.t); toast.t = setTimeout(() => e.classList.remove('on'), 1800) }
  function copy(t, what) { (navigator.clipboard ? navigator.clipboard.writeText(t) : Promise.reject()).then(() => toast(what + ' copied'), () => toast(t)) }
  function sheet(title, html) { $('sh-t').textContent = title; $('sh-b').innerHTML = html; $('sheet').hidden = false }
  $('sh-x').onclick = () => ($('sheet').hidden = true)

  // ---- the wallet: one key, made on first open, kept in this browser
  const KEY = 'vicetrench-key'
  let kp
  try { const s = localStorage.getItem(KEY); if (s) kp = W.Keypair.fromSecretKey(Uint8Array.from(JSON.parse(s))) } catch {}
  if (!kp) { kp = W.Keypair.generate(); try { localStorage.setItem(KEY, JSON.stringify(Array.from(kp.secretKey))) } catch {} }
  const me = kp.publicKey.toBase58()
  const B58 = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz'
  const b58 = (bytes) => { const d = [0]; for (const x of bytes) { let c = x; for (let j = 0; j < d.length; j++) { c += d[j] << 8; d[j] = c % 58; c = (c / 58) | 0 } while (c) { d.push(c % 58); c = (c / 58) | 0 } } let s = ''; for (const x of bytes) { if (x === 0) s += '1'; else break } for (let k = d.length - 1; k >= 0; k--) s += B58[d[k]]; return s }
  // the pump.fun launcher looks for a browser wallet: hand it this one (it signs here, nothing leaves the phone)
  const signOne = (tx) => { if (tx instanceof W.VersionedTransaction) tx.sign([kp]); else tx.partialSign(kp); return tx }
  const SHIM = { isPhantom: false, publicKey: kp.publicKey, connect: async () => ({ publicKey: kp.publicKey }), signTransaction: async (t) => signOne(t), signAllTransactions: async (ts) => ts.map(signOne),
    }
  try { Object.defineProperty(window, 'phantom', { value: { solana: SHIM }, configurable: true, writable: true }) } catch {}
  const shimmed = () => window.phantom && window.phantom.solana === SHIM
  const nacl = () => import('https://cdn.jsdelivr.net/npm/tweetnacl@1.0.3/+esm').then((m) => m.default)
  const signText = async (text) => b58((await nacl()).sign.detached(new TextEncoder().encode(text), kp.secretKey))

  let balance = 0, solUsd = 0
  async function refresh() {
    try { balance = await conn.getBalance(kp.publicKey) } catch {}
    const s = sol(balance) + ' SOL'; $('bal-home').textContent = s; $('w-bal').textContent = s
    $('w-usd').textContent = solUsd ? '≈ $' + ((balance / 1e9) * solUsd).toFixed(2) : ' '
  }
  fetch('https://lite-api.jup.ag/price/v3?ids=So11111111111111111111111111111111111111112').then((r) => r.json()).then((j) => { solUsd = (j.So11111111111111111111111111111111111111112 || {}).usdPrice || 0; refresh() }).catch(() => {})
  $('addr-home').textContent = short(me); $('w-addr-t').textContent = me
  $('w-addr').onclick = () => copy(me, 'Address')
  $('w-recv').onclick = () => sheet('Receive SOL', `<p>Send SOL on Solana to this address. It arrives in seconds.</p><code>${me}</code>`)
  $('w-backup').onclick = () => sheet('Your key', `<p>This key is your wallet. Anyone with it can spend your SOL. Keep it somewhere safe; import it into Phantom to use this wallet anywhere.</p><code>${b58(kp.secretKey)}</code>`)
  async function activity() {
    try {
      const s = await conn.getSignaturesForAddress(kp.publicKey, { limit: 10 })
      $('w-act').innerHTML = s.length ? s.map((x) => `<a class="it" target="_blank" rel="noopener" href="https://solscan.io/tx/${x.signature}"><i>tx</i><div><b>${short(x.signature)}</b><small>${x.blockTime ? new Date(x.blockTime * 1000).toLocaleString() : ''}</small></div><em>${x.err ? 'failed' : ''}</em></a>`).join('') : '<p class="empty">No activity yet.</p>'
    } catch {}
  }

  // ---- home: clock, date, the app grid and dock
  const APPS = [
    ['wallet', 'Wallet', 'linear-gradient(160deg,#ffd36e,#ff8a3d)', '<path d="M4 8h16v11H4z M4 8l12-4v4 M16 13.5h2" fill="none" stroke="#fff" stroke-width="2" stroke-linejoin="round"/>'],
    ['missions', 'Missions', 'linear-gradient(160deg,#ff3d7f,#9b2cff)', '<path d="M12 3l2.6 5.4 5.9.8-4.3 4.1 1 5.8L12 16.3 6.8 19.1l1-5.8L3.5 9.2l5.9-.8z" fill="#fff"/>'],
    ['pay', 'Pay', 'linear-gradient(160deg,#4ee2a0,#14a3a3)', '<path d="M5 12h12 M13 7l5 5-5 5" fill="none" stroke="#fff" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"/>'],
    ['launch', 'Launch', 'linear-gradient(160deg,#ff8a3d,#ff3d7f)', '<path d="M12 3c3 2.5 4.5 6 4 10l-2 3h-4l-2-3c-.5-4 1-7.5 4-10z M9 16l-2.5 4 3.5-1.5 M15 16l2.5 4-3.5-1.5" fill="#fff"/><circle cx="12" cy="10" r="1.8" fill="#ff3d7f"/>'],
    ['proof', 'Proof', 'linear-gradient(160deg,#6b7cff,#9b2cff)', '<path d="M5 12.5l4.5 4.5L19 7.5" fill="none" stroke="#fff" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"/>'],
  ]
  const TINT = { wallet: '#ffc24a', missions: '#ff5a8a', pay: '#4ee2a0', launch: '#ff8a3d', proof: '#8f9bff' }, DOT = { missions: 1, wallet: 1 }
  const icon = ([id, name, bg, g]) => `<button class="ico${DOT[id] ? ' nd' : ''}" data-go="${id}" data-name="${name}" aria-label="${name}"><i><svg viewBox="0 0 24 24">${g.replace(/#fff/g, TINT[id] || '#fff').replace(/#ff3d7f/g, '#15161b')}</svg></i></button>`
  // a few everyday apps beside ours, so it reads as a phone (they open nothing yet)
  const EXTRA = [['msg', 'Messages', '<path d="M4 6.5A2.5 2.5 0 0 1 6.5 4h11A2.5 2.5 0 0 1 20 6.5v7a2.5 2.5 0 0 1-2.5 2.5H10l-4.5 4v-4A2.5 2.5 0 0 1 4 13.5z" fill="#3fa9f5"/>'], ['cam', 'Camera', '<rect x="3.5" y="7" width="17" height="12.5" rx="3" fill="none" stroke="#fff" stroke-width="2"/><circle cx="12" cy="13.2" r="3.3" fill="none" stroke="#fff" stroke-width="2"/>'],
    ['map', 'Maps', '<path d="M12 21s-6-5.6-6-10.5a6 6 0 0 1 12 0C18 15.4 12 21 12 21z" fill="#4ad991"/><circle cx="12" cy="10.5" r="2.4" fill="#15161b"/>'], ['music', 'Music', '<path d="M9 18.5V6l10-2v12" fill="none" stroke="#ff5a8a" stroke-width="2" stroke-linejoin="round"/><circle cx="6.8" cy="18.5" r="2.4" fill="#ff5a8a"/><circle cx="16.8" cy="16" r="2.4" fill="#ff5a8a"/>'],
    ['photos', 'Photos', '<g transform="translate(12 12)"><path d="M0 0 L0 -8 A8 8 0 0 1 6.9 -4z" fill="#ff5a7a"/><path d="M0 0 L6.9 -4 A8 8 0 0 1 6.9 4z" fill="#ffb84a"/><path d="M0 0 L6.9 4 A8 8 0 0 1 0 8z" fill="#ffe14a"/><path d="M0 0 L0 8 A8 8 0 0 1 -6.9 4z" fill="#4ad991"/><path d="M0 0 L-6.9 4 A8 8 0 0 1 -6.9 -4z" fill="#3fa9f5"/><path d="M0 0 L-6.9 -4 A8 8 0 0 1 0 -8z" fill="#a87bff"/></g>'],
    ['set', 'Settings', '<circle cx="12" cy="12" r="3" fill="none" stroke="#c9ccd3" stroke-width="2"/><path d="M12 3v3 M12 18v3 M3 12h3 M18 12h3 M5.6 5.6l2.1 2.1 M16.3 16.3l2.1 2.1 M5.6 18.4l2.1-2.1 M16.3 7.7l2.1-2.1" stroke="#c9ccd3" stroke-width="2" stroke-linecap="round"/>']]
  const extra = ([id, name, g]) => `<button class="ico soon" data-name="${name}" aria-label="${name}"><i><svg viewBox="0 0 24 24">${g}</svg></i></button>`
  $('grid').innerHTML = [APPS[0], APPS[1], APPS[2], APPS[3], ...EXTRA.slice(0, 4).map(extra), APPS[4], ...EXTRA.slice(4).map(extra)].map((a) => (typeof a === 'string' ? a : icon(a))).join('')
  // the pill names the app under the finger (or the last one opened)
  $('grid').addEventListener('pointerover', (e) => { const b = e.target.closest('.ico'); if (b) $('gpill').textContent = b.dataset.name })
  $('grid').addEventListener('click', (e) => { const b = e.target.closest('.ico.soon'); if (b) toast(b.dataset.name + ' is just for show') })
  const tick = () => { const d = new Date(); $('clock').textContent = d.getHours() + ':' + String(d.getMinutes()).padStart(2, '0'); $('g-time').textContent = (d.getHours() % 12 || 12) + ':' + String(d.getMinutes()).padStart(2, '0') + (d.getHours() < 12 ? ' am' : ' pm'); $('date').textContent = d.toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric' }) }
  tick(); setInterval(tick, 15000)
  // ---- navigation
  const OPEN = { wallet: () => { refresh(); activity() }, missions: () => missions(), proof: () => proof(), pay: () => {}, launch: () => {} }
  function go(id) { document.querySelectorAll('.view').forEach((v) => v.classList.toggle('on', v.id === 'v-' + id)); OPEN[id]?.(); history.replaceState(null, '', id === 'home' ? location.pathname + location.search : '#' + id) }
  document.addEventListener('click', (e) => { const g = e.target.closest('[data-go]'); if (g) go(g.dataset.go); if (e.target.closest('.back')) go('home') })
  function seg(id, cb) { [...$(id).children].forEach((b) => (b.onclick = () => { [...$(id).children].forEach((x) => x.classList.remove('on')); b.classList.add('on'); cb(b.dataset.v) })) }

  // ---- press (the backend): every call tolerates it being offline before launch
  const press = (p, body) => fetch(VP.press + p, body ? { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) } : {}).then(async (r) => { const j = await r.json().catch(() => ({})); if (!r.ok || j.error) throw new Error(j.error || 'Vicetrench is not live yet'); return j })

  // ---- Missions: link a console, points this round, latest unlocks
  let plat = 'psn'
  seg('m-plat', (v) => { plat = v; $('m-gamer').placeholder = v === 'psn' ? 'Your PSN ID' : 'Your Xbox gamertag'; $('m-code').hidden = true })
  async function missions() {
    press('/me?wallet=' + me).then((m) => {
      const a = (m.accounts || [])[0]
      $('m-pts').textContent = (m.points ?? 0).toLocaleString() + ' pts'
      if (a) { $('m-link').hidden = true; $('m-linked').hidden = false; $('m-who').textContent = (a.platform === 'psn' ? 'PlayStation · ' : 'Xbox · ') + a.gamer; $('m-paid').textContent = 'Paid so far: ' + sol(+(m.paidTotalLamports || 0)) + ' SOL' }
    }).catch(() => {})
    press('/stats').then((s) => { if (s.nextRoundAt) $('m-next').textContent = 'Next round in ' + Math.max(1, Math.round((s.nextRoundAt - Date.now()) / 60000)) + ' min · ' + sol(+(s.poolLamports || 0)) + ' SOL in the pool' }).catch(() => {})
    press('/feed').then((f) => { const L = f.rows || f || []; if (L.length) $('m-feed').innerHTML = L.slice(0, 12).map((t) => `<div class="it"><i>${t.platform === 'psn' ? 'PS' : 'XB'}</i><div><b>${esc(t.name)}</b><small>${esc(t.gamer)} · ${esc(t.grade || '')}</small></div><em>+${t.points ?? t.rep ?? 0}</em></div>`).join('') }).catch(() => {})
  }
  let linkCode = null
  $('m-start').onclick = async () => {
    const gamer = $('m-gamer').value.trim(); if (!gamer) return toast('Enter your ' + (plat === 'psn' ? 'PSN ID' : 'gamertag'))
    $('m-start').disabled = true
    try { const r = await press('/link/start', { platform: plat, gamer, wallet: me }); linkCode = r; $('m-code-t').textContent = r.code; $('m-where').textContent = r.where || (plat === 'psn' ? 'PlayStation "About me"' : 'Xbox bio'); $('m-code').hidden = false }
    catch (e) { toast(e.message) } finally { $('m-start').disabled = false }
  }
  $('m-check').onclick = async () => {
    if (!linkCode) return
    $('m-check').disabled = true
    try { const gamer = $('m-gamer').value.trim(); await press('/link/check', { platform: plat, gamer, wallet: me, signature: await signText(linkCode.message) }); toast('Linked'); missions() }
    catch (e) { toast(e.message) } finally { $('m-check').disabled = false }
  }

  // ---- Pay: to a gamertag (looked up on the press) or to an address
  let kind = 'psn', target = null
  seg('p-kind', (v) => { kind = v; target = null; $('p-to').value = ''; $('p-who').innerHTML = '&nbsp;'; $('p-to').placeholder = v === 'psn' ? 'Their PSN ID' : v === 'xbox' ? 'Their Xbox gamertag' : 'Solana address' })
  $('p-to').onchange = async () => {
    const v = $('p-to').value.trim(); target = null; $('p-who').innerHTML = '&nbsp;'; if (!v) return
    if (kind === 'addr') { try { target = new W.PublicKey(v).toBase58(); $('p-who').textContent = 'To ' + short(target) } catch { $('p-who').textContent = 'That is not a Solana address' } return }
    $('p-who').textContent = 'Looking up ' + v + '…'
    try { const r = await press('/resolve/' + kind + '/' + encodeURIComponent(v)); target = r.wallet; $('p-who').textContent = 'To ' + r.gamer + ' · ' + short(r.wallet) } catch (e) { $('p-who').textContent = /not linked/.test(e.message) ? v + " hasn't linked Vicetrench yet" : e.message }
  }
  $('p-send').onclick = async () => {
    if (!target) { await $('p-to').onchange(); if (!target) return }
    const amt = parseFloat($('p-amt').value); if (!(amt > 0)) return toast('Enter an amount')
    const lamports = Math.round(amt * 1e9); if (lamports + 10000 > balance) return toast('Not enough SOL')
    $('p-send').disabled = true; $('p-send').textContent = 'Sending…'
    try {
      const tx = new W.Transaction().add(W.SystemProgram.transfer({ fromPubkey: kp.publicKey, toPubkey: new W.PublicKey(target), lamports }))
      const sig = await conn.sendTransaction(tx, [kp]); await conn.confirmTransaction(sig, 'confirmed')
      $('p-note').innerHTML = `Sent ${amt} SOL. <a class="link" style="padding:0" target="_blank" rel="noopener" href="https://solscan.io/tx/${sig}">View</a>`; toast('Sent'); refresh()
    } catch (e) { toast(String(e.message || e).slice(0, 80)) } finally { $('p-send').disabled = false; $('p-send').textContent = 'Send' }
  }

  // ---- Launch: a pump.fun coin from this wallet, address ending in "vice", with a receipt
  const SUF = VP.suffix || 'vice', KK = 'vicetrench-mints'
  let keys = []; try { keys = JSON.parse(localStorage.getItem(KK) || '[]') } catch {}
  const free = () => keys.find((k) => !k.used), saveKeys = () => { try { localStorage.setItem(KK, JSON.stringify(keys)) } catch {} }
  let eng = null, grinding = null
  function grind() {
    if (free()) return Promise.resolve(free()); if (grinding) return grinding
    grinding = (async () => { eng = eng || await DZZ.engine({ threads: Math.max(2, (navigator.hardwareConcurrency || 4) - 1) }); let n = 0
      return await new Promise((ok) => eng.start({ suffix: SUF }, { onTick: (d) => { n += d; $('l-cost').innerHTML = 'Finding an address ending in <b>' + SUF + '</b> · ' + Math.round(n / 1000) + 'K tried' },
        onHit: (h) => { if (!h.mint.endsWith(SUF)) return; eng.stop(); const k = { mint: h.mint, scalar: h.scalar }; keys.push(k); saveKeys(); $('l-cost').innerHTML = 'Address ready: <b>…' + h.mint.slice(-8) + '</b>'; ok(k) } })) })().finally(() => (grinding = null))
    return grinding
  }
  let file = null
  $('l-img').onchange = (e) => { file = e.target.files[0]; if (file) $('l-drop').innerHTML = `<img alt="" src="${URL.createObjectURL(file)}">` }
  $('l-name').addEventListener('focus', () => grind().catch(() => {}), { once: true })
  $('l-go').onclick = async () => {
    const name = $('l-name').value.trim(), sym = $('l-tk').value.trim().replace(/^[$]+/, '').toUpperCase(), buy = parseFloat($('l-buy').value) || 0
    if (!file) return toast('Add a picture'); if (!name) return toast('Name it'); if (!/^[A-Z0-9]{1,10}$/.test(sym)) return toast('Ticker: 1 to 10 letters or digits')
    if (buy < 0 || buy > (VP.maxLaunchBuy || 0.1)) return toast('First buy is 0 to ' + (VP.maxLaunchBuy || 0.1) + ' SOL')
    if (!shimmed()) return toast('Turn off your wallet extension on this page, or open Vicetrench on your phone')
    await refresh(); const need = 0.025e9 + buy * 1e9; if (balance < need) return toast('Needs about ' + sol(need) + ' SOL in the wallet')
    const b = $('l-go'); b.disabled = true; const step = (t) => (b.textContent = t)
    try {
      step('Finding address…'); const k = await grind(); const before = balance
      const image = await PumpLaunch.prepareImage(file)
      const r = await PumpLaunch.launch({ owner: me, name, symbol: sym, description: 'Launched from Vicetrench.', image, website: location.origin, pair: 'SOL', buy, mint: k.mint, signMint: (m) => DZZ.sign(k.scalar, m) }, (t) => step(t.charAt(0).toUpperCase() + t.slice(1)))
      k.used = Date.now(); saveKeys(); await refresh()
      $('l-form').hidden = true; $('l-rcpt').hidden = false
      $('l-rcpt').innerHTML = `<img alt="" src="${esc(r.image)}"><h2>$${esc(sym)}</h2><p>is live on pump.fun</p><div class="ca2">${esc(r.mint)}</div><dl><div><dt>Paid</dt><dd>${sol(before - balance)} SOL</dd></div><div><dt>Wallet</dt><dd>${sol(balance)} SOL</dd></div></dl>
        <a class="pill wide hot" style="display:grid;place-items:center" target="_blank" rel="noopener" href="https://pump.fun/coin/${esc(r.mint)}">Open on pump.fun</a><a class="link" target="_blank" rel="noopener" href="https://solscan.io/tx/${esc(r.signature)}">Receipt on Solscan</a><button class="link" id="l-again">Launch another</button>`
      $('l-again').onclick = () => { $('l-rcpt').hidden = true; $('l-form').hidden = false; b.disabled = false; step('Launch on pump.fun'); grind().catch(() => {}) }
    } catch (e) { const m = String(e.message || e); toast(m.slice(0, 90)); b.disabled = false; step('Launch on pump.fun') }
  }

  // ---- Proof: every round with its transactions
  async function proof() {
    $('r-gh').href = VP.github || '#'
    press('/stats').then((s) => { $('r-total').textContent = sol(+(s.paidTotalLamports || 0)) + ' SOL'; $('r-sub').textContent = (s.rounds || 0) + ' rounds · ' + (s.players || 0) + ' players linked' }).catch(() => {})
    press('/payouts').then((p) => { const L = p.rounds || p || []; if (L.length) $('r-list').innerHTML = L.map((r) => `<a class="it" target="_blank" rel="noopener" href="https://solscan.io/tx/${esc(((r.txs || [])[0] || {}).sig || '')}"><i>#${r.round}</i><div><b>${sol(+(r.paidLamports || 0))} SOL to ${r.players} players</b><small>${new Date(r.at).toLocaleString()} · ${(r.txs || []).length} transactions</small></div><em>${esc(r.status || '')}</em></a>`).join('') }).catch(() => {})
  }

  // ---- the page around the phone
  $('gh').href = VP.github || '#'; $('gh').textContent = 'GitHub'
  if (VP.x) { $('xl').href = VP.x; $('xl').hidden = false }
  if (VP.live && VP.ca) { $('ca').hidden = false; $('ca-t').textContent = VP.ca; $('ca').onclick = () => copy(VP.ca, 'CA') }
  refresh(); setInterval(refresh, 30000)
  const start = (location.hash || '').slice(1); if (start && $('v-' + start)) go(start)
  // the website drives this phone by changing the hash (#launch, #wallet, … or empty for home)
  addEventListener('hashchange', () => { const h = (location.hash || '').slice(1); if (!h) { document.querySelectorAll('.view').forEach((v) => v.classList.toggle('on', v.id === 'v-home')) } else if ($('v-' + h) && !$('v-' + h).classList.contains('on')) go(h) })
  // first open on a phone: one line on what this is
  if (window.top === window && matchMedia('(max-width:820px)').matches && !localStorage.getItem('vicetrench-hi')) { try { localStorage.setItem('vicetrench-hi', '1') } catch {} sheet('Vicetrench', '<p>The phone for GTA VI. The money is real.</p><p>This is your wallet; it was just made on this phone. Link your PlayStation or Xbox in Missions and real GTA VI trophies pay SOL every round.</p>') }
})()
