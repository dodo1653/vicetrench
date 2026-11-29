// set live + ca (and x) on launch day. press = the Vicetrench backend (trophy rounds, gamertag lookup, proof).
// Running locally (127.0.0.1 / localhost), the phone talks to `wrangler dev` on :8787.
const LOCAL = /^(127\.0\.0\.1|localhost)$/.test(location.hostname)
window.VP = { live: true, ca: '8c7PRWEeDNmTkbF9ryAbXHcJrAWwqfwTFRYNJxhTRNCH', x: '', github: 'https://github.com/dodo1653/vicetrench',
  press: LOCAL ? 'http://127.0.0.1:8787' : 'https://vicetrench-press.trenchcounty.workers.dev', rpc: 'https://solana-rpc.publicnode.com', suffix: 'vice', maxLaunchBuy: 0.1 }
