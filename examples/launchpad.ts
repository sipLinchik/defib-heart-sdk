// A launchpad that gives every new coin a Defib heart.
// Option A (no server): build the instructions yourself.  Option B: ask the Defib API for a ready transaction.
//   RPC_URL=https://... KEYPAIR=~/creator.json URI=https://.../meta.json npx tsx examples/launchpad.ts [api]
import { readFileSync } from 'node:fs';
import { Connection, Keypair } from '@solana/web3.js';
import { api, buildTransaction, decodeTransaction, launchWithHeartIxs } from '../src/index.js';

const conn = new Connection(process.env.RPC_URL ?? 'https://api.mainnet-beta.solana.com', 'confirmed');
const creator = Keypair.fromSecretKey(Uint8Array.from(JSON.parse(readFileSync(process.env.KEYPAIR!, 'utf8'))));
const coin = { name: 'Pulse', symbol: 'PULSE', uri: process.env.URI ?? 'https://example.com/pulse.json' };
const buyLamports = 10_000_000n; // 0.01 SOL first buy

let tx;
if (process.argv[2] === 'api') {
  // B. the API builds it and signs with a fresh mint keypair; you add the creator signature
  const r = await api.launch({ creator: creator.publicKey.toBase58(), ...coin, buyLamports });
  console.log('mint:', r.mint);
  tx = decodeTransaction(r.transaction);
  tx.sign([creator]);
} else {
  // A. on-chain only: create → fee sharing 80/20 locked → first buy → init_heart
  const mint = Keypair.generate();
  const ixs = await launchWithHeartIxs(conn, { creator: creator.publicKey, mint: mint.publicKey, ...coin, buyLamports });
  tx = await buildTransaction(conn, creator.publicKey, ixs); // adds Defib's public lookup table: fits one transaction
  tx.sign([creator, mint]);
  console.log('mint:', mint.publicKey.toBase58());
}

const sim = await conn.simulateTransaction(tx);
console.log('simulation:', sim.value.err ?? 'ok');
if (process.env.SEND) console.log('launched:', await conn.sendTransaction(tx));
