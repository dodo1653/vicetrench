# Checking Vicetrench's payouts yourself

Vicetrench pays players in SOL. Every round, the press sends plain SOL transfers from one hot wallet to the players' wallets and lists
every transaction at `/payouts`. You don't have to trust that list: `verify.py` reads each transaction from the Solana chain
and checks it against the list.

## What you need

- Python 3.11 or newer. Nothing else: no packages to install, no keys, no wallet. The script only reads.

## Check the live payouts

```
python verify.py --live
```

This reads the last 50 rounds from `https://vicetrench-press.trenchcounty.workers.dev/payouts`, gets the hot wallet address from
`/stats`, and checks every transaction against Solana mainnet (`https://api.mainnet-beta.solana.com`).

The public RPC limits how fast you can call it. If you hit limits, use your own RPC (any provider works):

```
python verify.py --live --rpc https://your-rpc.example.com
```

## Check a saved copy

Save `/payouts` to a file and check that (for example a copy someone posted, or an older list):

```
curl https://vicetrench-press.trenchcounty.workers.dev/payouts > rounds.json
python verify.py --file rounds.json --hot <hot wallet address>
```

The file can be the `/payouts` list, a single round from `/payouts/<round>`, or `{ "hot": "<address>", "rounds": [...] }`.
The hot wallet address is `hot` in `/stats`.

## What it checks

For every transaction in every round:

1. The transaction exists on chain, is finalized, and did not fail.
2. The hot wallet paid its fee and is its only signer.
3. It holds nothing but SOL transfers out of the hot wallet (and, optionally, the ComputeBudget instructions that set the
   network fee). No other program is called.
4. The transfers go to exactly the wallets listed for it, for exactly the listed amounts.
5. Each listed wallet's SOL balance went up by exactly the listed amount in that transaction.

For every round:

- No transaction is counted twice, in this round or any other.
- The listed payments add up to the round's `paidLamports`, and that is not more than its `budgetLamports`.
- Each player got their fair share: `floor(budget x their points / the round's points)` lamports.

Amounts are in lamports: 1 SOL = 1,000,000,000 lamports.

## Reading the result

```
 round  status              txs  paid to       paid SOL  result
     1  skipped               0        0    0.000000000  PASS (nothing sent)
     2  paid                  1        2    0.949999999  PASS
```

- `PASS (nothing sent)`: the round paid nothing (no new points, or the budget was below the minimum, in which case the points
  carry over to the next round).
- `PASS`: every transaction of the round checked out.
- `FAIL`: something did not match. The lines under the table say what. The script then exits with code 1, so you can use
  it in scripts and CI.

## Options

| Option | What it does |
|---|---|
| `--live` | Read the rounds from the press. |
| `--file <path>` | Read the rounds from a file. |
| `--api <url>` | Another press `/payouts` URL (with `--live`). |
| `--rpc <url>` | Another Solana RPC. |
| `--hot <address>` | The hot wallet to check against (otherwise from `/stats` or the file). |
| `--commitment confirmed` | Accept confirmed transactions too (default: finalized only). |
| `--wait <seconds>` | Keep retrying a transaction that is not found yet (useful right after a round). |
| `--delay <seconds>` | Pause between RPC calls (default 0.25 with `--live`). |
