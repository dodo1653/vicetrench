// Vicetrench site: links, CA, the playlist that drives the live phone, the payout rounds from the press, copy buttons.
(function () {
  var C = window.VP || {}, $ = function (i) { return document.getElementById(i) }
  var GH = C.github || 'https://github.com/dodo1653/vicetrench'
  document.querySelectorAll('.ghl').forEach(function (a) { a.href = GH }); document.querySelectorAll('.ghl-v').forEach(function (a) { a.href = GH + '/blob/main/proof/verify.py' })
  if (C.x) { $('xl').href = C.x; $('xl').hidden = false }
  function toast(t) { var e = $('toast'); e.textContent = t; e.classList.add('on'); clearTimeout(toast.t); toast.t = setTimeout(function () { e.classList.remove('on') }, 1600) }
  function copy(t, what) { (navigator.clipboard ? navigator.clipboard.writeText(t) : Promise.reject()).then(function () { toast(what + ' copied') }, function () { toast(t) }) }
  if (C.live && C.ca) { $('ca').hidden = false; $('ca-t').textContent = C.ca; $('ca').onclick = function () { copy(C.ca, 'CA') } }
  document.querySelectorAll('[data-copy]').forEach(function (b) { b.onclick = function () { copy(b.dataset.copy, 'Command') } })

  // the live phone: open an app inside it (same origin, so we can just change its hash)
  var app = $('app')
  function open(id) { try { app.contentWindow.location.hash = id === 'home' ? '' : id } catch (e) {} }
  $('homeBtn').onclick = function () { open('home') }
  $('goLaunch').onclick = function () { open('launch'); if (innerWidth < 980) $('app').scrollIntoView({ behavior: 'smooth', block: 'center' }) }

  // the playlist: one row per app; the feature card on the left explains the chosen one and opens it on the phone
  var APPS = [
    ['launch', 'Launch', 'A coin from the phone, in one tap.', 'Name it, add a picture, press launch. The phone\'s own wallet signs it, the address ends in <span class="mono">vice</span>, and you get a receipt with the cost and your balance.'],
    ['wallet', 'Wallet', 'A wallet that lives on your phone.', 'Made the first time you open Vicetrench. No extension, no sign-up. Send, receive, back up the key and use it in Phantom anytime.'],
    ['missions', 'Missions', 'Real trophies, real SOL.', 'Link your PSN ID or Xbox gamertag once. Every GTA VI trophy you unlock earns points, and every six hours SOL is paid to your wallet by points.'],
    ['pay', 'Pay', 'Pay anyone by gamertag.', 'Send SOL to a PSN ID or an Xbox gamertag. No addresses to copy, as long as they use Vicetrench too.'],
    ['proof', 'Proof', 'Every payout, in the open.', 'Every round with its transactions. Check any of them yourself with one script.'],
  ]
  $('list').innerHTML = APPS.map(function (a, i) { return '<li><button data-i="' + i + '"' + (i === 0 ? ' class="on"' : '') + '><span class="num mono">' + String(i + 1).padStart(2, '0') + '</span><b>' + a[1] + '</b><small>' + a[2] + '</small></button></li>' }).join('')
  function pick(i) { var a = APPS[i]; $('fK').textContent = a[1]; $('fT').textContent = a[2]; $('fP').innerHTML = a[3]; $('fGo').textContent = 'Open ' + a[1] + ' on the phone'; $('fGo').onclick = function () { open(a[0]); $('phone').scrollIntoView({ behavior: 'smooth' }) }
    document.querySelectorAll('#list button').forEach(function (b) { b.classList.toggle('on', +b.dataset.i === i) }); open(a[0]) }
  $('list').addEventListener('click', function (e) { var b = e.target.closest('button[data-i]'); if (b) pick(+b.dataset.i) })
  $('fGo').onclick = function () { open('launch'); $('phone').scrollIntoView({ behavior: 'smooth' }) }

  // the rounds, straight from the press (empty until launch)
  var sol = function (l) { return (l / 1e9).toLocaleString('en-US', { maximumFractionDigits: 4 }) }
  fetch((C.press || '') + '/payouts').then(function (r) { return r.json() }).then(function (p) {
    var L = (p.rounds || p || []).filter(function (r) { return r.status !== 'skipped' }).slice(0, 8); if (!L.length) return
    $('rounds').innerHTML = L.map(function (r) { var sig = ((r.txs || [])[0] || {}).sig || ''; return '<div class="tx-r"><span class="mono">#' + r.round + '</span><span>' + r.players + '</span><span class="mono pos">' + sol(+r.paidLamports || 0) + ' SOL</span><a class="mono" target="_blank" rel="noopener" href="https://solscan.io/tx/' + sig + '">' + sig.slice(0, 6) + '…' + sig.slice(-6) + '</a></div>' }).join('')
  }).catch(function () {})
})()
