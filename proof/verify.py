#!/usr/bin/env python3
"""Vicetrench proof verifier: checks every round the press says it paid against the Solana chain itself.

Standard library only (Python 3.11+). Nothing to install, no keys, read-only.

    python verify.py --live                     # the live press + Solana mainnet
    python verify.py --file rounds.json --hot <hot wallet address> [--rpc <url>]

For every transaction of every round it checks:
  1. the transaction exists, is finalized and has no error
  2. its fee payer (and only signer) is the press hot wallet
  3. it holds only System Program transfers out of the hot wallet (+ optional ComputeBudget instructions), and no inner calls
  4. the transfers go exactly to the listed recipients, for exactly the listed lamports
  5. each recipient's SOL balance went up by exactly the listed lamports in that transaction
and for every round: no transaction is listed twice (across all rounds), the listed payments add up to paidLamports,
paidLamports is not more than budgetLamports, and each recipient got floor(budget x points / round points).
It prints a PASS / FAIL table and exits with 1 if anything fails (2 if it could not read the rounds at all).
"""
import argparse
import json
import sys
import time
import urllib.error
import urllib.request

SYSTEM = "11111111111111111111111111111111"
COMPUTE_BUDGET = "ComputeBudget111111111111111111111111111111"
DEFAULT_API = "https://vicetrench-press.trenchcounty.workers.dev/payouts"
DEFAULT_RPC = "https://api.mainnet-beta.solana.com"
B58 = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz"


def b58decode(s):
    n = 0
    for ch in s:
        i = B58.find(ch)
        if i < 0:
            raise ValueError("not base58")
        n = n * 58 + i
    raw = n.to_bytes((n.bit_length() + 7) // 8, "big") if n else b""
    return b"\x00" * (len(s) - len(s.lstrip("1"))) + raw


def http_json(url, body=None, tries=6):
    data = json.dumps(body).encode() if body is not None else None
    headers = {"content-type": "application/json", "accept": "application/json", "user-agent": "vicetrench-verify/1"}
    for i in range(tries):
        try:
            req = urllib.request.Request(url, data=data, headers=headers, method="POST" if data else "GET")
            with urllib.request.urlopen(req, timeout=30) as r:
                return json.loads(r.read().decode())
        except urllib.error.HTTPError as e:
            if e.code in (429, 500, 502, 503, 504) and i < tries - 1:   # public RPCs rate-limit: back off and try again
                time.sleep(1.5 * (i + 1))
                continue
            raise
        except urllib.error.URLError:
            if i < tries - 1:
                time.sleep(1.5 * (i + 1))
                continue
            raise


class Rpc:
    def __init__(self, url, delay):
        self.url, self.delay, self.n = url, delay, 0

    def call(self, method, params):
        self.n += 1
        if self.delay:
            time.sleep(self.delay)
        j = http_json(self.url, {"jsonrpc": "2.0", "id": self.n, "method": method, "params": params})
        if "error" in j:
            raise RuntimeError(f"{method}: {j['error'].get('message', j['error'])}")
        return j.get("result")

    def tx(self, sig, commitment):
        return self.call("getTransaction", [sig, {"encoding": "json", "commitment": commitment, "maxSupportedTransactionVersion": 0}])


def check_tx(rpc, t, hot, commitment, wait):
    """Returns a list of problems with one listed transaction (empty = PASS)."""
    sig = t.get("sig")
    recips = t.get("recipients") or []
    if not sig:
        return ["a transaction without a signature"]
    deadline = time.time() + wait
    while True:
        tx = rpc.tx(sig, commitment)
        if tx or time.time() >= deadline:
            break
        time.sleep(3)
    if not tx:
        return [f"{sig[:12]}..: not found at commitment '{commitment}'"]
    errs = []
    meta, msg = tx.get("meta") or {}, tx["transaction"]["message"]
    if meta.get("err") is not None:
        errs.append(f"{sig[:12]}..: failed on chain: {meta['err']}")
    keys = list(msg["accountKeys"])
    loaded = meta.get("loadedAddresses") or {}
    keys += loaded.get("writable", []) + loaded.get("readonly", [])
    if keys[0] != hot:
        errs.append(f"{sig[:12]}..: fee payer is {keys[0]}, not the hot wallet {hot}")
    if msg["header"]["numRequiredSignatures"] != 1:
        errs.append(f"{sig[:12]}..: {msg['header']['numRequiredSignatures']} signers (expected the hot wallet alone)")
    if meta.get("innerInstructions"):
        errs.append(f"{sig[:12]}..: has inner instructions")
    sent = {}
    for ix in msg["instructions"]:
        prog = keys[ix["programIdIndex"]]
        if prog == COMPUTE_BUDGET:
            continue
        if prog != SYSTEM:
            errs.append(f"{sig[:12]}..: calls program {prog}")
            continue
        data = b58decode(ix["data"])
        if len(data) != 12 or int.from_bytes(data[:4], "little") != 2:
            errs.append(f"{sig[:12]}..: a System instruction that is not a plain transfer")
            continue
        src, dst = keys[ix["accounts"][0]], keys[ix["accounts"][1]]
        if src != hot:
            errs.append(f"{sig[:12]}..: a transfer from {src}, not the hot wallet")
        sent[dst] = sent.get(dst, 0) + int.from_bytes(data[4:], "little")
    listed = {}
    for r in recips:
        listed[r["wallet"]] = listed.get(r["wallet"], 0) + int(r["lamports"])
    if sent != listed:
        extra = {w: v for w, v in sent.items() if listed.get(w) != v}
        missing = {w: v for w, v in listed.items() if sent.get(w) != v}
        errs.append(f"{sig[:12]}..: transfers do not match the listed recipients (on chain {extra}, listed {missing})")
    pre, post = meta.get("preBalances") or [], meta.get("postBalances") or []
    for w, lam in listed.items():
        if w == hot or w not in keys:
            errs.append(f"{sig[:12]}..: recipient {w} is not in the transaction")
            continue
        i = keys.index(w)
        delta = post[i] - pre[i]
        if delta != lam:
            errs.append(f"{sig[:12]}..: {w} went up {delta} lamports, listed {lam}")
    return errs


def check_round(rpc, rnd, hot, commitment, wait, seen):
    errs, n_rec, paid = [], 0, 0
    budget, points = int(rnd.get("budgetLamports") or 0), int(rnd.get("points") or 0)
    for t in rnd.get("txs") or []:
        if t.get("sig") in seen:
            errs.append(f"{t['sig'][:12]}..: listed twice (also in round {seen[t['sig']]})")
        seen[t.get("sig")] = rnd.get("round")
        errs += check_tx(rpc, t, hot, commitment, wait)
        for r in t.get("recipients") or []:
            n_rec += 1
            paid += int(r["lamports"])
            if "points" in r and points > 0 and int(r["lamports"]) != budget * int(r["points"]) // points:
                errs.append(f"{r['wallet']}: got {r['lamports']}, its share is floor({budget} x {r['points']} / {points}) = {budget * int(r['points']) // points}")
    if paid != int(rnd.get("paidLamports") or 0):
        errs.append(f"listed payments add up to {paid}, the round says paidLamports {rnd.get('paidLamports')}")
    if paid > budget:
        errs.append(f"paid {paid} lamports, more than the budget {budget}")
    return errs, n_rec, paid


def main():
    ap = argparse.ArgumentParser(description="Check Vicetrench's payouts against the Solana chain.")
    src = ap.add_mutually_exclusive_group(required=True)
    src.add_argument("--live", action="store_true", help="read the rounds from the live press (--api)")
    src.add_argument("--file", help="read the rounds from a JSON file (the /payouts list, one round, or { hot, rounds })")
    ap.add_argument("--api", default=DEFAULT_API, help=f"the press /payouts URL (default {DEFAULT_API})")
    ap.add_argument("--rpc", default=DEFAULT_RPC, help=f"Solana RPC URL (default {DEFAULT_RPC})")
    ap.add_argument("--hot", help="the hot wallet address (default: /stats of the press with --live, or 'hot' in the file)")
    ap.add_argument("--commitment", default="finalized", choices=["finalized", "confirmed"], help="default finalized")
    ap.add_argument("--wait", type=float, default=0, help="seconds to keep retrying a transaction that is not found yet (default 0)")
    ap.add_argument("--delay", type=float, default=None, help="seconds between RPC calls (default 0.25 for --live, 0 for --file)")
    a = ap.parse_args()

    hot = a.hot
    try:
        if a.live:
            rounds = http_json(a.api)
            if not hot:
                hot = http_json(a.api.rsplit("/payouts", 1)[0] + "/stats")["hot"]
        else:
            with open(a.file, encoding="utf-8") as f:
                doc = json.load(f)
            if isinstance(doc, dict) and "rounds" in doc:
                hot, rounds = hot or doc.get("hot"), doc["rounds"]
            else:
                rounds = doc if isinstance(doc, list) else [doc]
    except Exception as e:
        print(f"could not read the rounds: {e}")
        return 2
    if not hot:
        print("the hot wallet is unknown: pass --hot <address>")
        return 2
    rpc = Rpc(a.rpc, a.delay if a.delay is not None else (0.25 if a.live else 0))

    print(f"hot wallet {hot}\nrpc        {a.rpc} ({a.commitment})\n")
    print(f"{'round':>6}  {'status':<18} {'txs':>4} {'paid to':>8} {'paid SOL':>14}  result")
    seen, failed, problems = {}, 0, []
    for rnd in sorted(rounds, key=lambda r: r.get("round", 0)):
        try:
            errs, n_rec, paid = check_round(rpc, rnd, hot, a.commitment, a.wait, seen)
        except Exception as e:
            errs, n_rec, paid = [f"could not check: {e}"], 0, 0
        txs = len(rnd.get("txs") or [])
        result = "PASS" if not errs else "FAIL"
        if not txs and not errs:
            result = "PASS (nothing sent)"
        failed += 1 if errs else 0
        print(f"{rnd.get('round', '?'):>6}  {str(rnd.get('status', '?')):<18} {txs:>4} {n_rec:>8} {paid / 1e9:>14.9f}  {result}")
        problems += [f"  round {rnd.get('round')}: {e}" for e in errs]
    total_tx = len(seen)
    print(f"\n{len(rounds)} round(s), {total_tx} transaction(s) checked: {'ALL PASS' if not failed else f'{failed} round(s) FAILED'}")
    if problems:
        print("\n".join(problems))
    return 1 if failed else 0


if __name__ == "__main__":
    sys.exit(main())
