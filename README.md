# @defib/heart

**Hearts are now a protocol. Anyone can build on them.**

A Defib heart is a small on-chain market maker that lives inside a pump.fun coin. It is funded by the coin's own
creator fees: **80%** go to the coin's heart vault, **20%** buy back and burn $DEFIB. The heart buys dips, sells
strength and burns what it earns. The split is locked on pump.fun forever. Nobody, including the creator and Defib,
can withdraw from a heart.

This SDK lets any launchpad, bot or dev give a coin a heart:

- **attach** a heart to an existing pump.fun coin (one transaction, signed by the creator),
- **launch** a new coin with a heart from the first block,
- **read** any heart straight from chain,
- or use the **Defib API v1** client when you would rather not build transactions yourself.

Everything is enforced by the [Defib program](https://github.com/sipLinchik/defib-program)
(`H1XTqTjK77vksJzKRXPivJMGMfwwPbhHJRRBrFM7C2tP`, Solana mainnet). The instruction builders only need an RPC.

## Install

```bash
npm i github:sipLinchik/defib-heart-sdk @solana/web3.js
```

Node 18+ or any modern browser. ESM and CommonJS builds with types are included.

## Attach a heart to an existing coin

The coin's creator (or the admin of its unlocked fee sharing) signs one transaction:
sweep creator fees if needed → fee sharing `[heart vault 80%, burn vault 20%]` → lock → `init_heart`.

```ts
import { Connection } from '@solana/web3.js';
import { attachHeartIxs, buildTransaction, getEligibility } from '@defib/heart';

const conn = new Connection(RPC_URL, 'confirmed');

const el = await getEligibility(conn, mint);          // 'refused' | 'waiting' | 'connected' | 'active'
if (el.status === 'waiting' || el.status === 'connected') {
  const { instructions, steps } = await attachHeartIxs(conn, { mint, creator: wallet.publicKey });
  const tx = await buildTransaction(conn, wallet.publicKey, instructions);
  const sig = await wallet.sendTransaction(tx, conn);   // or tx.sign([keypair]) + conn.sendTransaction(tx)
}
```

Locking is permanent: once the split is set, it can never be changed. `attachHeartIxs` refuses coins the heart cannot
work with (not pump.fun, legacy SPL token, cashback / holder-reward / mayhem coins, fees already locked elsewhere) and
tells you why.

## Launch a coin with a heart

```ts
import { Keypair } from '@solana/web3.js';
import { buildTransaction, launchWithHeartIxs } from '@defib/heart';

const mint = Keypair.generate();
const ixs = await launchWithHeartIxs(conn, {
  creator: wallet.publicKey,
  mint: mint.publicKey,
  name: 'Pulse',
  symbol: 'PULSE',
  uri: 'https://example.com/pulse.json',  // your metadata JSON
  buyLamports: 10_000_000n,               // optional first buy (0.01 SOL)
  // quote: 'DEFIB',                      // trade against $DEFIB instead of SOL (no first buy)
});
const tx = await buildTransaction(conn, wallet.publicKey, ixs);  // uses Defib's public lookup table: fits one tx
tx.sign([mint]);                                                  // then the creator signs and sends
```

Order inside the transaction: `create_v2 → create_fee_sharing_config → update_fee_shares (80/20, locked) → [first buy] → init_heart`.
The split is locked before the first buy, so the creator never receives creator fees: they go to the heart from the first trade.

## Read a heart

```ts
import { getHeart, heartPdas } from '@defib/heart';

const heart = await getHeart(conn, mint);   // null when the coin has no heart
// { capital, buys, sells, quiet, burned, volume, vaultLamports, heartVault, heartState, ... }

const { heartVault, heartState, burnVault, sharingConfig } = heartPdas(mint);  // pure, no RPC
```

For coins quoted in $DEFIB the heart's amounts are raw $DEFIB (6 decimals) instead of lamports.

## API v1 client

`https://usedefib.com/api/v1` — no key, open CORS. OpenAPI: [`/api/v1/openapi.json`](https://usedefib.com/api/v1/openapi.json).

```ts
import { api, decodeTransaction } from '@defib/heart';

const { hearts } = await api.hearts();                  // every heart: reborn / launched / connected
const heart = await api.heart(mint);                    // one heart + counters + latest trades
const page = await api.trades(mint, { limit: 50 });     // page.next → api.trades(mint, { before: page.next })
const el = await api.eligibility(mint);                 // status / reason / the exact shares

const { transaction } = await api.attach({ mint, creator });             // unsigned, simulated
const launch = await api.launch({ creator, name, symbol, uri, buyLamports: '10000000', quote: 'SOL' });
const tx = decodeTransaction(launch.transaction);       // already signed by the new mint; add the creator's signature
```

Same with curl:

```bash
curl https://usedefib.com/api/v1/hearts
curl https://usedefib.com/api/v1/hearts/<mint>/eligibility
curl -X POST https://usedefib.com/api/v1/hearts/attach \
  -H 'content-type: application/json' -d '{"mint":"<mint>","creator":"<creator wallet>"}'
```

Limits: 120 reads and 10 transaction builds per minute per IP.

## Examples

```bash
RPC_URL=https://... KEYPAIR=~/creator.json MINT=<coin> npx tsx examples/attach.ts            # simulate; SEND=1 to send
RPC_URL=https://... KEYPAIR=~/creator.json URI=https://.../meta.json npx tsx examples/launchpad.ts [api]
```

## Reference

| Export | What it does |
| --- | --- |
| `attachHeartIxs(conn, { mint, creator, sweep? })` | Instructions that give an existing coin its heart (`sweep: 'auto'` simulates to decide on the fee sweeps). |
| `launchWithHeartIxs(conn, { creator, mint, name, symbol, uri, buyLamports?, quote? })` | Instructions of a new coin with a heart. |
| `getHeart(conn, mint)` | Decoded heart state from chain, or `null`. |
| `heartPdas(mint)` | Heart vault, heart state, burn vault, config, sharing config, bonding curve. |
| `getEligibility(conn, mint)` / `evaluateHeart(state, …)` | Status and reason, from chain only. |
| `initHeartIx(payer, mint)` | The raw Defib `init_heart` instruction (permissionless once fees are locked to the heart). |
| `buildTransaction(conn, payer, ixs)` | v0 transaction with Defib's public lookup tables, size-checked. |
| `api` / `new HeartApi(baseUrl)` | Client for API v1. |
| `DEFIB_PROGRAM_ID`, `DEFIB_MINT`, `LOOKUP_TABLES`, `HEART_BPS`, `BURN_BPS` | Constants. |

## License

MIT
