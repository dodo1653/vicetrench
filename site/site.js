// Vicepay site: the hero phone's island cycles real-looking events, the home screen is drawn here, and the story phone
// swaps its screen as each step scrolls into the middle of the window.
(function () {
  var C = window.VP || {}, $ = function (i) { return document.getElementById(i) }
  ;['gh', 'gh2'].forEach(function (i) { $(i).href = C.github || '#' }); $('gh3').href = (C.github || '#') + '/blob/main/proof/verify.py'
  if (C.live && C.ca) { $('ca').hidden = false; $('ca-t').textContent = C.ca; $('ca').onclick = function () { navigator.clipboard && navigator.clipboard.writeText(C.ca); var t = $('toast'); t.textContent = 'CA copied'; t.classList.add('on'); setTimeout(function () { t.classList.remove('on') }, 1600) } }
  var d = new Date(); $('lkDate').textContent = d.toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric' }); $('lkTime').textContent = d.getHours() + ':' + String(d.getMinutes()).padStart(2, '0')
  addEventListener('scroll', function () { $('nav').classList.toggle('s', scrollY > 10) }, { passive: true })

  // the Dynamic Island: shrink, change the line, grow again
  var LINES = ['Round 42 · +0.42 SOL', 'Gold trophy · +90 pts', 'lucia_v sent you 0.10 SOL', '$VICE launched · receipt ready'], k = 0
  if (!matchMedia('(prefers-reduced-motion: reduce)').matches) setInterval(function () { var i = $('isl'); i.classList.add('shut'); setTimeout(function () { k = (k + 1) % LINES.length; $('islT').textContent = LINES[k]; i.classList.remove('shut') }, 450) }, 3200)

  // the home screen: everyday apps (our own glyphs) with Vicepay's five among them, marked
  var G = {
    camera: '<rect x="3" y="7" width="18" height="13" rx="3" fill="none" stroke="#fff" stroke-width="2"/><circle cx="12" cy="13.5" r="3.6" fill="none" stroke="#fff" stroke-width="2"/><path d="M8.5 7l1.4-2.5h4.2L15.5 7" fill="none" stroke="#fff" stroke-width="2" stroke-linejoin="round"/>',
    msg: '<path d="M4 6.5A2.5 2.5 0 0 1 6.5 4h11A2.5 2.5 0 0 1 20 6.5v7a2.5 2.5 0 0 1-2.5 2.5H10l-4.5 4v-4h0A2.5 2.5 0 0 1 3 13.5z" fill="#fff"/>',
    map: '<path d="M12 21s-6-5.6-6-10.5a6 6 0 0 1 12 0C18 15.4 12 21 12 21z" fill="#fff"/><circle cx="12" cy="10.5" r="2.4" fill="#2fb36b"/>',
    music: '<path d="M9 18.5V6l10-2v12" fill="none" stroke="#fff" stroke-width="2" stroke-linejoin="round"/><circle cx="6.8" cy="18.5" r="2.4" fill="#fff"/><circle cx="16.8" cy="16" r="2.4" fill="#fff"/>',
    photos: '<g fill="#fff" opacity=".95"><ellipse cx="12" cy="7" rx="2.6" ry="4"/><ellipse cx="12" cy="17" rx="2.6" ry="4"/><ellipse cx="7" cy="12" rx="4" ry="2.6"/><ellipse cx="17" cy="12" rx="4" ry="2.6"/></g>',
    clock: '<circle cx="12" cy="12" r="8" fill="none" stroke="#fff" stroke-width="2"/><path d="M12 7.5V12l3 2" fill="none" stroke="#fff" stroke-width="2" stroke-linecap="round"/>',
    web: '<circle cx="12" cy="12" r="8" fill="none" stroke="#fff" stroke-width="2"/><path d="M14.8 9.2l-1.8 4.8-4.8 1.8 1.8-4.8z" fill="#fff"/>',
    notes: '<path d="M6 4h12v16H6z M9 9h6 M9 13h6 M9 17h4" fill="none" stroke="#fff" stroke-width="2" stroke-linejoin="round"/>',
    wallet: '<path d="M4 8h16v11H4z M4 8l12-4v4 M16 13.5h2" fill="none" stroke="#fff" stroke-width="2" stroke-linejoin="round"/>',
    missions: '<path d="M12 3l2.6 5.4 5.9.8-4.3 4.1 1 5.8L12 16.3 6.8 19.1l1-5.8L3.5 9.2l5.9-.8z" fill="#fff"/>',
    pay: '<path d="M5 12h12 M13 7l5 5-5 5" fill="none" stroke="#fff" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"/>',
    launch: '<path d="M12 3c3 2.5 4.5 6 4 10l-2 3h-4l-2-3c-.5-4 1-7.5 4-10z M9 16l-2.5 4 3.5-1.5 M15 16l2.5 4-3.5-1.5" fill="#fff"/>',
    proof: '<path d="M5 12.5l4.5 4.5L19 7.5" fill="none" stroke="#fff" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"/>',
  }
  var APPS = [['Camera', 'camera', '#3b3f4a,#1d2027'], ['Photos', 'photos', '#ff8bb3,#ff5a7a'], ['Maps', 'map', '#4ad991,#1f9e66'], ['Music', 'music', '#ff4f6d,#c3223f'],
    ['Wallet', 'wallet', '#ffd36e,#ff8a3d', 1], ['Missions', 'missions', '#ff3d7f,#9b2cff', 1], ['Pay', 'pay', '#4ee2a0,#14a3a3', 1], ['Launch', 'launch', '#ff8a3d,#ff3d7f', 1],
    ['Clock', 'clock', '#2b2d34,#111216'], ['Notes', 'notes', '#ffd65a,#f0b400'], ['Browser', 'web', '#5aa8ff,#2f6bff'], ['Proof', 'proof', '#6b7cff,#9b2cff', 1]]
  var ico = function (a, label) { return '<div class="ico' + (a[3] ? ' ours' : '') + '"><i style="background:linear-gradient(160deg,' + a[2] + ')"><svg viewBox="0 0 24 24">' + G[a[1]] + '</svg></i>' + (label ? '<span>' + a[0] + '</span>' : '') + '</div>' }
  $('hgrid').innerHTML = APPS.map(function (a) { return ico(a, true) }).join('')
  $('hdock').innerHTML = [APPS[1], APPS[4], APPS[6], APPS[3]].map(function (a) { return ico(a, false) }).join('')

  // reveal on scroll
  var io = new IntersectionObserver(function (es) { es.forEach(function (e) { if (e.isIntersecting) { e.target.classList.add('shown'); io.unobserve(e.target) } }) }, { threshold: .15 })
  document.querySelectorAll('.rv').forEach(function (el) { io.observe(el) })
  // the story: the step nearest the middle of the window picks the phone's screen
  var steps = [].slice.call(document.querySelectorAll('.st')), screens = [].slice.call(document.querySelectorAll('.sc'))
  function pick() { var mid = innerHeight * .5, best = 0, bd = 1e9; steps.forEach(function (s, i) { var r = s.getBoundingClientRect(), c = r.top + r.height / 2, dd = Math.abs(c - mid); if (dd < bd) { bd = dd; best = i } })
    steps.forEach(function (s, i) { s.classList.toggle('on', i === best) }); screens.forEach(function (s) { s.classList.toggle('on', +s.dataset.s === best) }) }
  addEventListener('scroll', pick, { passive: true }); addEventListener('resize', pick); pick()
})()
