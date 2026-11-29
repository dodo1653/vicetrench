// CI setup on a local validator: a test $VICETRENCH mint (classic SPL or Token-2022, TOKEN_PROGRAM=spl|2022) and the press hot wallet
// (derived from MASTER exactly as the press does), funded with RESERVE_SOL + 0.005 SOL: under MIN_ROUND_SOL, so the first round is
// skipped and its points carry over. Writes the state to $STATE (default ./.e2e-state.json) and prints the mint.
// PAYER_KEYPAIR=<keypair.json> funds everything from that key instead of the faucet (for a validator started with --mint <its pubkey>,
// e.g. on Windows, where the faucet needs a default wallet). MINT_KEYPAIR=<keypair.json> creates the test mint at that address, so the
// press can be started (with VICETRENCH_MINT) before the validator is up.
import { Connection, Keypair, LAMPORTS_PER_SOL, Transaction, SystemProgram } from '@solana/web3.js'
import { createMint, TOKEN_PROGRAM_ID, TOKEN_2022_PROGRAM_ID } from '@solana/spl-token'
import { writeFileSync, readFileSync } from 'node:fs'
import { hotKey } from '../src/keys.js'

const RPC = process.env.RPC || 'http://127.0.0.1:8899'
const MASTER = process.env.MASTER || 'ci-vicetrench-master'
const STATE = process.env.STATE || '.e2e-state.json'
const programId = process.env.TOKEN_PROGRAM === '2022' ? TOKEN_2022_PROGRAM_ID : TOKEN_PROGRAM_ID
const c = new Connection(RPC, 'confirmed')
const DEC = 6, HOT_START = 55_000_000   // 0.055 SOL

const funder = process.env.PAYER_KEYPAIR ? Keypair.fromSecretKey(Uint8Array.from(JSON.parse(readFileSync(process.env.PAYER_KEYPAIR, 'utf8')))) : null
async function airdrop(pk, lamports) {
  if (funder) return c.sendTransaction(new Transaction().add(SystemProgram.transfer({ fromPubkey: funder.publicKey, toPubkey: pk, lamports })), [funder]).then((s) => c.confirmTransaction(s, 'confirmed'))
  const sig = await c.requestAirdrop(pk, lamports)
  const bh = await c.getLatestBlockhash('confirmed')
  await c.confirmTransaction({ signature: sig, ...bh }, 'confirmed')
}

const payer = Keypair.generate()
const hot = await hotKey(MASTER)
await airdrop(payer.publicKey, 100 * LAMPORTS_PER_SOL)
await airdrop(hot.publicKey, HOT_START)
const mintKp = process.env.MINT_KEYPAIR ? Keypair.fromSecretKey(Uint8Array.from(JSON.parse(readFileSync(process.env.MINT_KEYPAIR, 'utf8')))) : Keypair.generate()
const mint = await createMint(c, payer, payer.publicKey, null, DEC, mintKp, { commitment: 'confirmed' }, programId)
writeFileSync(STATE, JSON.stringify({ mint: mint.toBase58(), payer: Array.from(payer.secretKey), hot: hot.publicKey.toBase58(), program: programId.toBase58(), decimals: DEC }))
console.log(mint.toBase58())
