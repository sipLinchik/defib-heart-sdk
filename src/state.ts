import type { Connection } from '@solana/web3.js';
import { PublicKey } from '@solana/web3.js';
import { DEFIB_PROGRAM_ID } from './constants.js';
import { heartPdas } from './pdas.js';

/** Decoded heart state account. Amounts are in the coin's quote: lamports for SOL coins, raw $DEFIB for $DEFIB coins. */
export interface HeartState {
  mint: PublicKey;
  /** quote the heart may trade with */
  capital: bigint;
  /** reference price (Q64) and last price the heart saw */
  refPrice: bigint;
  lastPrice: bigint;
  lastTradeSlot: bigint;
  /** unix seconds of the last price move the heart reacted to */
  lastMoveTs: bigint;
  buys: bigint;
  sells: bigint;
  quiet: bigint;
  /** coin tokens burned by the heart (raw, 6 decimals) */
  burned: bigint;
  /** total quote volume traded by the heart */
  volume: bigint;
  /** crank compensation paid */
  crankComp: bigint;
}

export const HEART_STATE_TAG = 0xd3;

/** Decode a heart state account's data. Throws if it is not one. */
export function decodeHeartState(data: Uint8Array): HeartState {
  const d = Buffer.from(data);
  if (d.length < 139 || d[0] !== HEART_STATE_TAG) throw new Error('not a Defib heart state account');
  const u128 = (o: number) => d.readBigUInt64LE(o) + (d.readBigUInt64LE(o + 8) << 64n);
  return {
    mint: new PublicKey(d.subarray(3, 35)),
    capital: d.readBigUInt64LE(35),
    refPrice: u128(43),
    lastPrice: u128(59),
    lastTradeSlot: d.readBigUInt64LE(75),
    lastMoveTs: d.readBigInt64LE(83),
    buys: d.readBigUInt64LE(91),
    sells: d.readBigUInt64LE(99),
    quiet: d.readBigUInt64LE(107),
    burned: d.readBigUInt64LE(115),
    volume: d.readBigUInt64LE(123),
    crankComp: d.readBigUInt64LE(131),
  };
}

export interface Heart extends HeartState {
  heartState: PublicKey;
  heartVault: PublicKey;
  /** lamports in the heart vault (for SOL coins: the heart's balance incl. rent) */
  vaultLamports: bigint;
}

/** Read a coin's heart from chain. Returns null when the coin has no heart. */
export async function getHeart(conn: Connection, mint: PublicKey | string, programId: PublicKey = DEFIB_PROGRAM_ID): Promise<Heart | null> {
  const p = heartPdas(mint, programId);
  const [state, vault] = await conn.getMultipleAccountsInfo([p.heartState, p.heartVault], 'confirmed');
  if (!state || !state.owner.equals(programId)) return null;
  return { ...decodeHeartState(state.data), heartState: p.heartState, heartVault: p.heartVault, vaultLamports: BigInt(vault?.lamports ?? 0) };
}
