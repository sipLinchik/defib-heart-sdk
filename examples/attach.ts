// Give an existing pump.fun coin its Defib heart. Run as the coin's creator.
//   RPC_URL=https://... KEYPAIR=~/creator.json MINT=<coin mint> npx tsx examples/attach.ts          (dry run: simulate only)
//   SEND=1 ...                                                                                     (sign and send)
import { readFileSync } from 'node:fs';
import { Connection, Keypair } from '@solana/web3.js';
import { attachHeartIxs, buildTransaction, getEligibility, getHeart } from '../src/index.js';

const conn = new Connection(process.env.RPC_URL ?? 'https://api.mainnet-beta.solana.com', 'confirmed');
const creator = Keypair.fromSecretKey(Uint8Array.from(JSON.parse(readFileSync(process.env.KEYPAIR!, 'utf8'))));
const mint = process.env.MINT!;

// 1. can this coin get a heart?
const el = await getEligibility(conn, mint);
console.log(`status: ${el.status} (${el.reason})`);
if (el.status === 'refused' || el.status === 'active') process.exit(0);

// 2. fee sharing [heart 80%, burn 20%] + lock + init_heart, one transaction
const { instructions, steps } = await attachHeartIxs(conn, { mint, creator: creator.publicKey });
console.log('steps:', steps.join(' → '));
const tx = await buildTransaction(conn, creator.publicKey, instructions);
tx.sign([creator]);

if (!process.env.SEND) {
  const sim = await conn.simulateTransaction(tx);
  console.log('simulation:', sim.value.err ?? 'ok');
  process.exit(0);
}
const sig = await conn.sendTransaction(tx);
await conn.confirmTransaction(sig, 'confirmed');
console.log('attached:', sig);

// 3. the heart is live
const heart = await getHeart(conn, mint);
console.log('heart vault', heart?.heartVault.toBase58(), 'capital', heart?.capital);
