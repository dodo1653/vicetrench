// Every key the press uses comes from one secret, MASTER. Nothing secret is stored.
//   hotKey    the press hot wallet: receives the SOL (creator fees or any SOL sent to it), pays every round and its network fees   'vicetrench-hot-1'
//   adminKey  Bearer token for the /admin routes (or set the ADMIN_KEY secret)                                                      'vicetrench-admin-1'
import { Keypair } from '@solana/web3.js'

async function hmac(master, label, hash = 'SHA-512') {
  const sub = globalThis.crypto.subtle, enc = new TextEncoder()
  const k = await sub.importKey('raw', enc.encode(master), { name: 'HMAC', hash }, false, ['sign'])
  return new Uint8Array(await sub.sign('HMAC', k, enc.encode(label)))
}
export const hotKey = async (master) => Keypair.fromSeed((await hmac(master, 'vicetrench-hot-1')).subarray(0, 32))
export const adminKey = async (master) => Array.from((await hmac(master, 'vicetrench-admin-1', 'SHA-256')).subarray(0, 24), (b) => b.toString(16).padStart(2, '0')).join('')
