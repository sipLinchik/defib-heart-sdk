// Read-only mainnet check of the SDK (nothing is signed or sent): heart decode, attach + launch simulations.
// RPC_URL=<mainnet rpc> CREATOR=<creator of a coin> MINT=<that coin> PAYER=<any funded wallet> tsx test/mainnet-readonly.ts
import { Connection, Keypair, PublicKey } from '@solana/web3.js';
import { attachHeartIxs, buildTransaction, getEligibility, getHeart, heartPdas, launchWithHeartIxs } from '../src/index.js';

const conn = new Connection(process.env.RPC_URL ?? 'https://api.mainnet-beta.solana.com', 'confirmed');
const sim = async (payer: PublicKey, ixs: Parameters<typeof buildTransaction>[2]) => {
  const tx = await buildTransaction(conn, payer, ixs);
  const r = await conn.simulateTransaction(tx, { sigVerify: false, replaceRecentBlockhash: true });
  return { bytes: tx.serialize().length, err: r.value.err, logs: (r.value.logs ?? []).slice(-4) };
};

for (const m of (process.env.HEARTS ?? '').split(',').filter(Boolean)) {
  const h = await getHeart(conn, m);
  console.log('heart', m, h ? { capital: h.capital, buys: h.buys, sells: h.sells, quiet: h.quiet, burned: h.burned, volume: h.volume, vault: h.vaultLamports } : null);
}
for (const mint of (process.env.MINTS ?? '').split(',').filter(Boolean)) {
  const el = await getEligibility(conn, mint);
  console.log('eligibility', mint, el.status, el.authority);
  if (!el.authority) continue;
  try {
    const a = await attachHeartIxs(conn, { mint, creator: el.authority });
    console.log('attach', a.steps.join(' → '), await sim(new PublicKey(el.authority), a.instructions));
  } catch (e) {
    console.log('attach refused:', (e as Error).message);
  }
}
if (!process.env.PAYER) process.exit(0);
const payer = new PublicKey(process.env.PAYER);
const mint = Keypair.generate().publicKey;
console.log('pdas', Object.fromEntries(Object.entries(heartPdas(mint)).map(([k, v]) => [k, v.toBase58()])));
const meta = { name: 'SDK Test', symbol: 'SDKT', uri: 'https://usedefib.com/meta/x-0000.json' };
console.log('launch SOL + 0.01 buy', await sim(payer, await launchWithHeartIxs(conn, { creator: payer, mint, ...meta, buyLamports: 10_000_000n })));
console.log('launch DEFIB', await sim(payer, await launchWithHeartIxs(conn, { creator: payer, mint: Keypair.generate().publicKey, ...meta, quote: 'DEFIB' })));
