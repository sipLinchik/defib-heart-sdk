import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Keypair, PublicKey } from '@solana/web3.js';
import { BURN_BPS, decodeHeartState, evaluateHeart, HEART_BPS, HeartApi, heartPdas, initHeartIx } from '../src/index.js';

test('heartPdas: stable addresses (matches the Defib program seeds)', () => {
  const p = heartPdas('14owkKiu7bJfCKjEM4ht7EfjRZ2WCGyHSbi1koB9WAgK');
  assert.equal(p.config.toBase58(), '27JYCftJYvfRgqBbuSVWuCkWcmYdiQuzjJSTRjb7J4zg');
  assert.equal(p.burnVault.toBase58(), 'FCB2R2WmMJgiEfwG5Rs9pgfv8oqvkvHpvprLQSv4imG5');
  assert.ok(PublicKey.isOnCurve(p.heartVault.toBytes()) === false);
});

test('decodeHeartState', () => {
  const d = Buffer.alloc(139);
  d[0] = 0xd3;
  const mint = Keypair.generate().publicKey;
  mint.toBuffer().copy(d, 3);
  d.writeBigUInt64LE(5n, 35);
  d.writeBigUInt64LE(7n, 91);
  d.writeBigUInt64LE(9n, 123);
  const h = decodeHeartState(d);
  assert.equal(h.mint.toBase58(), mint.toBase58());
  assert.equal(h.capital, 5n);
  assert.equal(h.buys, 7n);
  assert.equal(h.volume, 9n);
  assert.throws(() => decodeHeartState(Buffer.alloc(139)));
});

test('evaluateHeart', () => {
  const H = Keypair.generate().publicKey.toBase58(), B = Keypair.generate().publicKey.toBase58();
  const ours = [{ address: H, shareBps: HEART_BPS }, { address: B, shareBps: BURN_BPS }];
  const base = { isPump: true, complete: false, token2022: true, quoteSol: true, sharing: null, heartExists: false };
  assert.equal(evaluateHeart({ ...base, isPump: false }, H, B).status, 'refused');
  assert.equal(evaluateHeart(base, H, B).status, 'waiting');
  assert.equal(evaluateHeart({ ...base, sharing: { locked: true, shareholders: ours } }, H, B).status, 'connected');
  assert.equal(evaluateHeart({ ...base, sharing: { locked: true, shareholders: ours }, heartExists: true }, H, B).status, 'active');
  assert.equal(evaluateHeart({ ...base, sharing: { locked: true, shareholders: [...ours].reverse() } }, H, B).status, 'refused');
  assert.equal(evaluateHeart({ ...base, cashback: true }, H, B).status, 'refused');
});

test('initHeartIx layout', () => {
  const payer = Keypair.generate().publicKey, mint = Keypair.generate().publicKey;
  const ix = initHeartIx(payer, mint);
  assert.deepEqual([...ix.data], [10]);
  assert.equal(ix.keys.length, 7);
  assert.ok(ix.keys[0].isSigner && ix.keys[0].isWritable);
  assert.equal(ix.keys[4].pubkey.toBase58(), heartPdas(mint).heartVault.toBase58());
});

test('HeartApi: paths, bigint bodies, errors', async () => {
  const calls: { url: string; init?: RequestInit }[] = [];
  const f = (async (url: string, init?: RequestInit) => {
    calls.push({ url, init });
    if (url.endsWith('/hearts/nope')) return new Response(JSON.stringify({ error: 'Not found' }), { status: 404 });
    return new Response(JSON.stringify({ ok: true }), { status: 200 });
  }) as typeof fetch;
  const a = new HeartApi('https://x.test/api/v1/', f);
  await a.trades('M', { before: 'sig', limit: 5 });
  assert.equal(calls[0].url, 'https://x.test/api/v1/hearts/M/trades?before=sig&limit=5');
  await a.launch({ creator: 'C', name: 'N', symbol: 'S', uri: 'https://u', buyLamports: 10n });
  assert.equal(JSON.parse(String(calls[1].init?.body)).buyLamports, '10');
  await assert.rejects(a.heart('nope'), (e: Error & { status?: number }) => e.status === 404 && e.message === 'Not found');
});
