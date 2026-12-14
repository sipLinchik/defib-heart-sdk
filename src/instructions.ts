// On-chain instruction builders. They talk to the RPC only (no Defib server): pump.fun calls come from the official
// @pump-fun/pump-sdk, the Defib call (init_heart) is built here. You sign and send.
import { GLOBAL_PDA, PumpSdk, bondingCurvePda, canonicalPumpPoolPda, feeSharingConfigPda } from '@pump-fun/pump-sdk';
import {
  type AddressLookupTableAccount, type Connection, PublicKey, SystemProgram, TransactionInstruction, TransactionMessage, VersionedTransaction,
} from '@solana/web3.js';
import BN from 'bn.js';
import {
  ASSOCIATED_TOKEN_PROGRAM_ID, BURN_BPS, DEFIB_MINT, DEFIB_PROGRAM_ID, HEART_BPS, IX_INIT_HEART, LOOKUP_TABLES, MAX_TX_BYTES, NATIVE_MINT,
  TOKEN_2022_PROGRAM_ID,
} from './constants.js';
import { attachAuthorityError, evaluateHeart, readPumpFeeState, type HeartStatus } from './eligibility.js';
import { heartPdas } from './pdas.js';

const sdk = new PumpSdk();

export class HeartError extends Error {
  constructor(message: string, readonly status?: HeartStatus, readonly logs?: string[]) {
    super(message);
    this.name = 'HeartError';
  }
}

/** Defib init_heart: permissionless once the coin's fee sharing is locked to [heart 80, burn 20]. `payer` pays the rent. */
export function initHeartIx(payer: PublicKey, mint: PublicKey, programId: PublicKey = DEFIB_PROGRAM_ID): TransactionInstruction {
  const p = heartPdas(mint, programId);
  return new TransactionInstruction({
    programId,
    data: Buffer.from([IX_INIT_HEART]),
    keys: [
      { pubkey: payer, isSigner: true, isWritable: true },
      { pubkey: p.config, isSigner: false, isWritable: false },
      { pubkey: mint, isSigner: false, isWritable: false },
      { pubkey: p.sharingConfig, isSigner: false, isWritable: false },
      { pubkey: p.heartVault, isSigner: false, isWritable: true },
      { pubkey: p.heartState, isSigner: false, isWritable: true },
      { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
    ],
  });
}

function ataIdempotentIx(payer: PublicKey, owner: PublicKey, mint: PublicKey, tokenProgram: PublicKey): TransactionInstruction {
  const ata = PublicKey.findProgramAddressSync([owner.toBuffer(), tokenProgram.toBuffer(), mint.toBuffer()], ASSOCIATED_TOKEN_PROGRAM_ID)[0];
  return new TransactionInstruction({
    programId: ASSOCIATED_TOKEN_PROGRAM_ID,
    data: Buffer.from([1]),
    keys: [
      { pubkey: payer, isSigner: true, isWritable: true },
      { pubkey: ata, isSigner: false, isWritable: true },
      { pubkey: owner, isSigner: false, isWritable: false },
      { pubkey: mint, isSigner: false, isWritable: false },
      { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
      { pubkey: tokenProgram, isSigner: false, isWritable: false },
    ],
  });
}

export interface AttachArgs {
  mint: PublicKey | string;
  /** creator of the coin (or the admin of its existing, unlocked fee sharing). Signs and pays. */
  creator: PublicKey | string;
  /**
   * Put the creator-fee sweeps first (needed when the coin has un-swept creator fees, pump error 6095 / 6033).
   * 'auto' (default) simulates without them first and adds them only if needed.
   */
  sweep?: boolean | 'auto';
  programId?: PublicKey;
}

export interface AttachResult {
  instructions: TransactionInstruction[];
  /** what the instructions do, in order */
  steps: string[];
  status: HeartStatus;
}

/**
 * Instructions that give an existing pump.fun coin its heart, in one transaction signed by `creator`:
 * [sweep creator fees] → create fee sharing → set [heart vault 80%, burn vault 20%] and lock (permanent) → init_heart.
 * For a coin already locked to the heart: only init_heart. Throws HeartError when the coin cannot get one.
 */
export async function attachHeartIxs(conn: Connection, a: AttachArgs): Promise<AttachResult> {
  const programId = a.programId ?? DEFIB_PROGRAM_ID;
  const m = new PublicKey(a.mint), u = new PublicKey(a.creator);
  const p = heartPdas(m, programId);
  const st = await readPumpFeeState(conn, m, programId);
  const ev = evaluateHeart(st, p.heartVault.toBase58(), p.burnVault.toBase58());
  if (ev.status === 'active') throw new HeartError('This coin already has a Defib heart.', ev.status);
  if (ev.status === 'refused') throw new HeartError(ev.reason, ev.status);
  const init = initHeartIx(u, m, programId);
  if (ev.status === 'connected') return { instructions: [init], steps: ['init_heart'], status: ev.status };
  const deny = attachAuthorityError(st, u.toBase58());
  if (deny) throw new HeartError(deny, ev.status);

  const core: TransactionInstruction[] = [];
  const steps: string[] = [];
  if (!st.sharing) {
    core.push(await sdk.createFeeSharingConfig({ creator: u, mint: m, pool: st.complete ? canonicalPumpPoolPda(m) : null }));
    steps.push('create_fee_sharing_config');
  }
  core.push(await sdk.updateFeeShares({
    authority: u, mint: m, bondingCurveComplete: st.complete,
    currentShareholders: st.sharing ? st.sharing.shareholders.map((s) => new PublicKey(s.address)) : [u],
    newShareholders: [{ address: p.heartVault, shareBps: HEART_BPS }, { address: p.burnVault, shareBps: BURN_BPS }],
  }));
  core.push(init);
  steps.push('update_fee_shares (heart 80 / burn 20, locked)', 'init_heart');

  const coinCreator = st.sharing ? feeSharingConfigPda(m) : u;
  const sweeps = async () => {
    const ixs = [await sdk.sweepCreatorFeeInstruction({ payer: u, mint: m, creator: coinCreator, quoteMint: NATIVE_MINT })];
    if (st.complete) ixs.push(await sdk.sweepPoolCreatorFeeInstruction({ payer: u, mint: m, coinCreator, quoteMint: NATIVE_MINT }));
    return ixs;
  };
  const withSweep = async (): Promise<AttachResult> => ({ instructions: [...(await sweeps()), ...core], steps: ['sweep_creator_fees', ...steps], status: ev.status });
  const plain: AttachResult = { instructions: core, steps, status: ev.status };
  const mode = a.sweep ?? 'auto';
  if (mode === true) return withSweep();
  if (mode === false) return plain;
  const lut = await loadLookupTables(conn, [LOOKUP_TABLES.launch]);
  const first = await simulate(conn, u, plain.instructions, lut);
  if (first.ok) return plain;
  const second = await withSweep();
  const r = await simulate(conn, u, second.instructions, lut);
  if (r.ok) return second;
  throw new HeartError(`The attach transaction fails in simulation: ${r.error}`, ev.status, r.logs);
}

async function simulate(conn: Connection, payer: PublicKey, ixs: TransactionInstruction[], luts: AddressLookupTableAccount[]) {
  let tx: VersionedTransaction;
  try {
    tx = await buildTransaction(conn, payer, ixs, { lookupTables: luts });
  } catch (e) {
    return { ok: false, error: (e as Error).message, logs: [] as string[] };
  }
  const sim = await conn.simulateTransaction(tx, { sigVerify: false, replaceRecentBlockhash: true, commitment: 'confirmed' });
  return { ok: !sim.value.err, error: JSON.stringify(sim.value.err), logs: sim.value.logs ?? [] };
}

export interface LaunchArgs {
  /** wallet that creates the coin, signs and pays */
  creator: PublicKey | string;
  /** the new coin's mint address (a fresh Keypair's public key; that keypair signs too) */
  mint: PublicKey;
  name: string;
  symbol: string;
  /** metadata JSON URL (name, symbol, description, image) */
  uri: string;
  /** optional first buy in lamports (SOL-quoted coins only) */
  buyLamports?: bigint;
  /** 'SOL' (default) or 'DEFIB': the coin trades against $DEFIB (no first buy in this transaction) */
  quote?: 'SOL' | 'DEFIB';
  programId?: PublicKey;
}

/** Expected tokens for `lam` lamports on a fresh curve (initial virtual reserves), minus 3% slippage. */
export function firstBuyTokens(lam: bigint): bigint {
  const l = Number(lam);
  return BigInt(Math.floor(((1.073e15 * l) / (30e9 + l)) * 0.97));
}

/**
 * Instructions of a new pump.fun coin with its own heart from the first block:
 * create_v2 → fee sharing → [heart 80 / burn 20] locked → [ATA + first buy] → init_heart.
 * Use `buildTransaction` (it adds Defib's public lookup table so this fits one transaction) and sign with creator + mint.
 */
export async function launchWithHeartIxs(conn: Connection, a: LaunchArgs): Promise<TransactionInstruction[]> {
  const programId = a.programId ?? DEFIB_PROGRAM_ID;
  const user = new PublicKey(a.creator), mint = a.mint;
  const p = heartPdas(mint, programId);
  if (!a.name || Buffer.byteLength(a.name) > 32) throw new HeartError('name: 1..32 bytes');
  if (!a.symbol || Buffer.byteLength(a.symbol) > 10) throw new HeartError('symbol: 1..10 bytes');
  if (!a.uri || Buffer.byteLength(a.uri) > 200) throw new HeartError('uri: 1..200 bytes');
  const init = initHeartIx(user, mint, programId);

  if ((a.quote ?? 'SOL') === 'DEFIB') {
    const defibMint = DEFIB_MINT;
    const mintInfo = await conn.getAccountInfo(defibMint);
    if (!mintInfo) throw new HeartError('$DEFIB mint not found on this cluster');
    const qtp = mintInfo.owner;
    const curve = await conn.getAccountInfo(bondingCurvePda(defibMint));
    if (!curve) throw new HeartError('$DEFIB has no pump curve on this cluster');
    let pumpQuote: Record<string, unknown> = { chain: [] };
    if (sdk.decodeBondingCurve(curve as never).complete) {
      const pool = canonicalPumpPoolPda(defibMint);
      const pi = await conn.getAccountInfo(pool);
      if (!pi) throw new HeartError('$DEFIB canonical pool not found');
      const o = 8 + 1 + 2 + 32 * 4;
      pumpQuote = { pool: { pool, baseVault: new PublicKey(pi.data.subarray(o, o + 32)), quoteVault: new PublicKey(pi.data.subarray(o + 32, o + 64)) }, chain: [] };
    }
    const create = await sdk.createV2Instruction({ mint, name: a.name, symbol: a.symbol, uri: a.uri, creator: user, user, mayhemMode: false,
      quoteMint: defibMint, quoteTokenProgram: qtp, pumpQuote } as never);
    const cs = await sdk.createFeeSharingConfig({ creator: user, mint, pool: null });
    const us = await sdk.updateFeeSharesV2({ authority: user, mint, currentShareholders: [user], quoteMint: defibMint, quoteTokenProgram: qtp,
      bondingCurveComplete: false, newShareholders: [{ address: p.heartVault, shareBps: HEART_BPS }, { address: p.burnVault, shareBps: BURN_BPS }] } as never);
    // $DEFIB accounts pump expects for a token-quoted coin: creator vault, heart vault, burn vault
    const atas = [us.keys[7].pubkey, p.heartVault, p.burnVault].map((o) => ataIdempotentIx(user, o, defibMint, qtp));
    return [create, cs, ...atas, us, init];
  }

  const gi = await conn.getAccountInfo(GLOBAL_PDA, 'confirmed');
  if (!gi) throw new HeartError('pump.fun Global not found on this cluster');
  const global = sdk.decodeGlobal(gi as never);
  const ixs: TransactionInstruction[] = [
    await sdk.createV2Instruction({ mint, name: a.name, symbol: a.symbol, uri: a.uri, creator: user, user, mayhemMode: false }),
    await sdk.createFeeSharingConfig({ creator: user, mint, pool: null }),
    await sdk.updateFeeShares({ authority: user, mint, bondingCurveComplete: false, currentShareholders: [user],
      newShareholders: [{ address: p.heartVault, shareBps: HEART_BPS }, { address: p.burnVault, shareBps: BURN_BPS }] }),
  ];
  const buy = a.buyLamports ?? 0n;
  if (buy > 0n) {
    ixs.push(ataIdempotentIx(user, user, mint, TOKEN_2022_PROGRAM_ID));
    ixs.push(await sdk.getBuyInstructionRaw({ user, mint, creator: p.sharingConfig, amount: new BN(firstBuyTokens(buy).toString()),
      solAmount: new BN(((buy * 103n) / 100n).toString()), tokenProgram: TOKEN_2022_PROGRAM_ID,
      feeRecipient: global.feeRecipients[0], buybackFeeRecipient: global.buybackFeeRecipients[0] } as never));
  }
  ixs.push(init);
  return ixs;
}

/** Fetch address lookup tables (missing ones are skipped). */
export async function loadLookupTables(conn: Connection, addresses: PublicKey[]): Promise<AddressLookupTableAccount[]> {
  const out: AddressLookupTableAccount[] = [];
  for (const a of addresses) {
    const r = await conn.getAddressLookupTable(a).catch(() => null);
    if (r?.value) out.push(r.value);
  }
  return out;
}

/**
 * v0 transaction for `payer` with Defib's public lookup tables (or your own). Unsigned: sign with the payer
 * (and the mint keypair for a launch), then send.
 */
export async function buildTransaction(conn: Connection, payer: PublicKey, instructions: TransactionInstruction[],
  opts: { lookupTables?: AddressLookupTableAccount[]; blockhash?: string } = {}): Promise<VersionedTransaction> {
  const luts = opts.lookupTables ?? await loadLookupTables(conn, [LOOKUP_TABLES.launch, LOOKUP_TABLES.launchQuotedInDefib]);
  const blockhash = opts.blockhash ?? (await conn.getLatestBlockhash('confirmed')).blockhash;
  const tx = new VersionedTransaction(new TransactionMessage({ payerKey: payer, recentBlockhash: blockhash, instructions }).compileToV0Message(luts));
  const size = tx.serialize().length;
  if (size > MAX_TX_BYTES) throw new HeartError(`transaction too large: ${size} bytes (max ${MAX_TX_BYTES})`);
  return tx;
}
