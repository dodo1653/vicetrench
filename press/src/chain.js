// Solana helpers for the press: the $VICETRENCH mint, holdings (the MIN_HOLD check), the SOL transfers out of the hot wallet.
// A round's payment transaction holds nothing but System Program transfers from the hot wallet (+ the two ComputeBudget
// instructions that set its priority fee), so anyone can read it on chain and check it (proof/verify.py does).
import { PublicKey, Transaction, SystemProgram, ComputeBudgetProgram } from '@solana/web3.js'
import { TOKEN_PROGRAM_ID, TOKEN_2022_PROGRAM_ID, getAssociatedTokenAddressSync } from '@solana/spl-token'
import bs58 from 'bs58'

export const TX_MAX = 18            // recipients per transaction: 18 transfers + 2 compute budget instructions ≈ 1,110 bytes, under the 1,232-byte limit
const PRIORITY_MICRO = 100_000      // priority fee, micro-lamports per compute unit (≈ 640 lamports for a full transaction)

export async function mintInfo(c, mint) {
  const a = await c.getAccountInfo(new PublicKey(mint))
  if (!a) throw new Error('VICETRENCH_MINT does not exist on this cluster')
  const programId = a.owner.equals(TOKEN_2022_PROGRAM_ID) ? TOKEN_2022_PROGRAM_ID : a.owner.equals(TOKEN_PROGRAM_ID) ? TOKEN_PROGRAM_ID : null
  if (!programId) throw new Error('VICETRENCH_MINT is not an SPL token mint')
  return { programId, decimals: a.data[44] }
}

const amountOf = (data) => (data && data.length >= 72 ? data.readBigUInt64LE(64) : 0n)

// what each owner holds of the mint (raw units): their associated account first, every token account of the mint when that is short
export async function holdings(c, owners, mint, programId, enough = 0n) {
  const m = new PublicKey(mint), out = new Map()
  for (let i = 0; i < owners.length; i += 100) {
    const part = owners.slice(i, i + 100)
    const atas = part.map((o) => getAssociatedTokenAddressSync(m, new PublicKey(o), true, programId))
    const infos = await c.getMultipleAccountsInfo(atas)
    part.forEach((o, k) => out.set(o, amountOf(infos[k]?.data)))
  }
  for (const o of owners) {
    if (out.get(o) >= enough && enough > 0n) continue
    const r = await c.getTokenAccountsByOwner(new PublicKey(o), { mint: m }).catch(() => null)
    if (!r) continue
    let sum = 0n
    for (const { account } of r.value) sum += amountOf(account.data)
    if (sum > out.get(o)) out.set(o, sum)
  }
  return out
}

// each wallet's account on chain: { lamports, executable } or null when it does not exist yet (a brand-new wallet with no SOL)
export async function accountsInfo(c, wallets) {
  const out = new Map()
  for (let i = 0; i < wallets.length; i += 100) {
    const part = wallets.slice(i, i + 100)
    const infos = await c.getMultipleAccountsInfo(part.map((w) => new PublicKey(w)))
    part.forEach((w, k) => out.set(w, infos[k] ? { lamports: BigInt(infos[k].lamports), executable: !!infos[k].executable } : null))
  }
  return out
}

// one payment transaction: [compute limit, compute price, transfer hot → wallet × n], signed by the hot wallet (its only signer and fee payer)
export async function transferTx(c, hot, to /* [{ wallet, lamports: bigint }] */) {
  if (!to.length || to.length > TX_MAX) throw new Error(`a payment transaction takes 1 to ${TX_MAX} recipients`)
  const tx = new Transaction().add(
    ComputeBudgetProgram.setComputeUnitLimit({ units: 1000 + 300 * to.length }),
    ComputeBudgetProgram.setComputeUnitPrice({ microLamports: PRIORITY_MICRO }),
    ...to.map((r) => SystemProgram.transfer({ fromPubkey: hot.publicKey, toPubkey: new PublicKey(r.wallet), lamports: BigInt(r.lamports) })))
  const { blockhash, lastValidBlockHeight } = await c.getLatestBlockhash('confirmed')
  tx.feePayer = hot.publicKey; tx.recentBlockhash = blockhash; tx.sign(hot)
  return { raw: tx.serialize(), sig: bs58.encode(tx.signature), lastValidBlockHeight }
}

// send a signed transaction and wait: 'ok', 'failed' (landed with an error) or 'expired' (its blockhash ran out and it never landed)
export async function sendAndWait(c, raw, sig, lastValidBlockHeight, maxMs = 75000) {
  const t0 = Date.now()
  await c.sendRawTransaction(raw, { skipPreflight: false, maxRetries: 0 }).catch((e) => { if (!/already been processed/i.test(e.message)) throw e })
  while (Date.now() - t0 < maxMs) {
    await new Promise((r) => setTimeout(r, 1200))
    const st = await sigState(c, sig)
    if (st !== 'pending') return st
    const h = await c.getBlockHeight('confirmed').catch(() => 0)
    if (h > lastValidBlockHeight) return (await sigState(c, sig)) === 'ok' ? 'ok' : 'expired'
    c.sendRawTransaction(raw, { skipPreflight: true, maxRetries: 0 }).catch(() => {})
  }
  return 'pending'
}
export const sigStatus = async (c, sig) => (await c.getSignatureStatuses([sig], { searchTransactionHistory: true })).value[0]
export async function sigState(c, sig) {
  const s = await sigStatus(c, sig)
  if (!s) return 'pending'
  if (s.err) return 'failed'
  return s.confirmationStatus === 'confirmed' || s.confirmationStatus === 'finalized' ? 'ok' : 'pending'
}
