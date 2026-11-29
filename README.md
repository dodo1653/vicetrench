# Vicetrench

**The phone for GTA VI. The money is real.**

| | |
|---|---|
| **Website** | https://vicetrnch.vercel.app |
| **App** | https://vicetrnch.vercel.app/app/ |
| **Mint (CA)** | `8c7PRWEeDNmTkbF9ryAbXHcJrAWwqfwTFRYNJxhTRNCH` |

Vicetrench is a phone app you keep next to your console. It holds a Solana wallet, and it pays you real SOL for the GTA VI trophies and achievements you unlock on PlayStation 5 or Xbox. You can also pay friends by gamertag and launch a coin in one tap.

Nothing is drawn over the game and nothing is modded. The game runs on your console as normal; Vicetrench reads your trophies from PlayStation Network or Xbox Live and pays you on Solana. Every payout is a public transaction that anyone can check with one command.

| | What it does today |
|---|---|
| **Wallet** | A wallet is made on your phone the first time you open it. No install, no extension, no sign-up. Back up the key whenever you like. |
| **Missions** | Link your PSN ID or Xbox gamertag by putting a short code in your profile bio. Every GTA VI trophy you unlock earns points. Every round (6 hours by default), SOL is paid straight to your wallet, split by points. |
| **Pay** | Send SOL to a PSN ID or Xbox gamertag (once that player has linked Vicetrench), or to any address. |
| **Launch** | Create a pump.fun coin from your phone's wallet. Its address ends in `vice`. You get a receipt with the cost and your balance. |
| **Proof** | Every round with its transactions, and a script that checks them against the chain. |

## How the money works

1. The press (the backend) watches every linked PSN / Xbox account for new GTA VI trophies.
2. Each trophy is worth points: bronze 15, silver 30, gold 90, platinum 300; Xbox achievements are worth gamerscore × 1.5. A trophy fewer than 5% of players have doubles.
3. At the end of each round, the hot wallet's SOL above a small reserve (for network fees) is the budget. Every player gets `floor(budget × their points / all points this round)` lamports, sent as a plain SOL transfer.
4. The hot wallet is funded from creator fees. Payouts depend on fees and are never guaranteed.

With `VICETRENCH_MINT` set, a wallet must also hold a minimum of $VICETRENCH at payout time to be paid. See `press/wrangler.toml`.

## Check every payout yourself

```sh
cd proof
python verify.py --live
```

`verify.py` uses only Python's standard library and needs no wallet or keys. For every transaction it checks that it is finalized, that the hot wallet paid it and is its only signer, that it contains nothing but SOL transfers, and that each player received exactly the listed amount. For every round it checks that the shares add up and match the points. Details: [`proof/README.md`](proof/README.md).

## Run it yourself

Requirements: Node.js 22+, Python 3.11+.

**The site and the phone** (static files, no build step):

```sh
node scripts/serve.mjs          # site on http://127.0.0.1:8080, the phone app on /app/
```

Open `/app/` in a phone-sized browser window or on your phone over your local network. Running locally, it talks to a press on `http://127.0.0.1:8787`.

Launch uploads the coin's picture and metadata through `/api/r` before creating the coin. Point it at any uploader that returns `{ uri, image }` with `UPLOAD_URL=https://your-uploader/api/r node scripts/serve.mjs`.

**The press** (a Cloudflare Worker with a SQLite Durable Object):

```sh
cd press
npm install
npx wrangler dev                # mock trophies until NPSSO / OPENXBL_KEY are set
```

With no PlayStation or Xbox keys, the press runs a mock provider: a linked account earns an example trophy every few minutes, so you can watch a full round end to end. Example trophies are **never paid** unless you set `PAY_MOCK=1` (for a devnet trial), so a live press without keys can't pay SOL for them. Point `RPC_URL` at devnet and fund the hot wallet (`hot` in `/stats`) with devnet SOL to see real transfers without real money.

**The tests** run on a local Solana validator with the press in test mode (`wrangler dev` with `TEST=1`, mock providers). The exact steps (validator, test mint, hot wallet, wrangler, `npm run e2e`, then `verify.py` on the rounds it produced) are in [`.github/workflows/press.yml`](.github/workflows/press.yml), which runs them on every push.

The suite covers linking (wrong code, wrong signature, one account per wallet), trophies and points, a skipped round that carries points over, a paid round with exact lamport amounts per wallet, a wallet excluded for holding too little, a crash before and after sending (no double pay), and `verify.py` against every round it produced, including tampered copies that must fail. CI runs it on every push for both SPL Token and Token-2022.

## API

| Route | Returns |
|---|---|
| `POST /link/start` `{ platform, gamer, wallet }` | a code to put in your PSN "About me" / Xbox bio, and the message to sign |
| `POST /link/check` `{ platform, gamer, wallet, signature }` | links the account once the code is found and the signature checks out |
| `GET /stats` | players, points, trophies, total paid, rounds, pool, next round time, hot wallet |
| `GET /me?wallet=` | your linked accounts, points this round, paid so far, eligibility |
| `GET /resolve/:platform/:gamer` | the wallet linked to a gamertag (for Pay) |
| `GET /board`, `GET /feed`, `GET /player/:platform/:gamer` | leaderboard, latest unlocks, one player |
| `GET /payouts`, `GET /payouts/:round` | every round with its transactions and recipients |

Amounts are lamports (1 SOL = 1,000,000,000), times are milliseconds since the epoch.

## Layout

```
site/     the website (index.html) and the phone app (site/app: wallet, missions, pay, launch, proof; plain HTML/JS)
press/    the backend: linking, trophy polling, rounds, payouts (Cloudflare Worker)
proof/    verify.py and how to use it
brand/    the mark
scripts/  a tiny static server for the site
```

## Deploying the press

Set the secrets with `npx wrangler secret put <NAME>`:
- `MASTER`: derives the hot wallet and the admin key. Keep it safe: it *is* the hot wallet.
- `NPSSO`: PlayStation sign-in cookie, for real trophy data.
- `OPENXBL_KEY`: xbl.io key, for real Xbox data.

Then set `GTA_PSN_NPCOMMID` / `GTA_XBOX_TITLEID` to GTA VI's trophy list and title, and `npx wrangler deploy`.

---

Independent open-source project. Not affiliated with, endorsed by or sponsored by Rockstar Games, Take-Two Interactive, Sony or Microsoft. GTA and Grand Theft Auto are trademarks of Take-Two Interactive. Payouts come from fees and are never guaranteed. Unaudited software: use at your own risk.

MIT licensed.
