// Can a pump.fun coin get a heart? Pure decision from on-chain state (same rules as the program's init_heart and the
// Defib API): Token-2022 mint, SOL-quoted curve, not cashback / holder-reward / mayhem, and fee sharing locked to
// exactly [heart vault 80%, burn vault 20%] in this order.
import { PumpSdk, feeSharingConfigPda } from '@pump-fun/pump-sdk';
import type { Connection } from '@solana/web3.js';
import { PublicKey } from '@solana/web3.js';
import { BURN_BPS, DEFIB_PROGRAM_ID, HEART_BPS, NATIVE_MINT, PUMP_PROGRAM_ID, TOKEN_2022_PROGRAM_ID } from './constants.js';
import { heartPdas } from './pdas.js';

export interface PumpFeeState {
  isPump: boolean;
  /** curve complete: the coin trades on PumpSwap */
  complete: boolean;
  token2022?: boolean;
  quoteSol?: boolean;
  mayhem?: boolean;
  cashback?: boolean;
  holderReward?: boolean;
  /** creator recorded on the curve */
  creator?: string;
  sharing: { locked: boolean; admin?: string; shareholders: { address: string; shareBps: number }[] } | null;
  heartExists: boolean;
}

export type HeartStatus = 'refused' | 'waiting' | 'connected' | 'active';

const sdk = new PumpSdk();

/** Read everything that decides whether a coin can get a heart (4 accounts, one RPC call). */
export async function readPumpFeeState(conn: Connection, mint: PublicKey | string, programId: PublicKey = DEFIB_PROGRAM_ID): Promise<PumpFeeState> {
  const m = typeof mint === 'string' ? new PublicKey(mint) : mint;
  const p = heartPdas(m, programId);
  const [curve, sharing, heart, mintAcc] = await conn.getMultipleAccountsInfo([p.bondingCurve, feeSharingConfigPda(m), p.heartState, m], 'confirmed');
  const isPump = !!curve && curve.owner.equals(PUMP_PROGRAM_ID);
  const st: PumpFeeState = { isPump, complete: false, sharing: null, heartExists: !!heart && heart.owner.equals(programId) };
  if (mintAcc) st.token2022 = mintAcc.owner.equals(TOKEN_2022_PROGRAM_ID);
  if (isPump && curve) {
    const bc = sdk.decodeBondingCurve(curve as never) as unknown as Record<string, unknown> & { creator?: PublicKey; quoteMint?: PublicKey };
    st.complete = !!bc.complete;
    st.mayhem = !!bc.isMayhemMode;
    st.cashback = !!bc.isCashbackCoin;
    st.holderReward = !!bc.isHolderReward;
    const q = bc.quoteMint ? bc.quoteMint.toBase58() : null;
    st.quoteSol = !q || q === PublicKey.default.toBase58() || q === NATIVE_MINT.toBase58();
    st.creator = bc.creator?.toBase58();
  }
  if (sharing) {
    const sc = sdk.decodeSharingConfig(sharing as never);
    st.sharing = { locked: !!sc.adminRevoked, admin: sc.admin.toBase58(), shareholders: sc.shareholders.map((s) => ({ address: s.address.toBase58(), shareBps: s.shareBps })) };
  }
  return st;
}

export function sharesMatch(shareholders: { address: string; shareBps: number }[], heartVault: string, burnVault: string): boolean {
  return shareholders.length === 2
    && shareholders[0].address === heartVault && shareholders[0].shareBps === HEART_BPS
    && shareholders[1].address === burnVault && shareholders[1].shareBps === BURN_BPS;
}

/** Status + a human-readable reason. `waiting` = attachable now (attachHeartIxs). */
export function evaluateHeart(st: PumpFeeState, heartVault: string, burnVault: string): { status: HeartStatus; reason: string } {
  const refuse = (reason: string) => ({ status: 'refused' as const, reason });
  if (!st.isPump) return refuse('Not a pump.fun coin: there is no pump.fun bonding curve for this address.');
  if (st.heartExists && st.sharing?.locked && sharesMatch(st.sharing.shareholders, heartVault, burnVault)) return { status: 'active', reason: 'The heart is beating.' };
  if (st.token2022 === false) return refuse('Legacy SPL token mint: hearts work only with Token-2022 pump.fun coins.');
  if (st.quoteSol === false) return refuse('This coin is quoted in another token, not SOL.');
  if (st.cashback) return refuse('Cashback coin: creator fees go back to traders, a heart would never be funded.');
  if (st.holderReward) return refuse('Holder-reward coin: creator fees are paid out to holders, a heart would never be funded.');
  if (st.mayhem) return refuse('Mayhem-mode coins cannot get a heart yet.');
  if (!st.sharing) return { status: 'waiting', reason: 'No fee sharing yet: attach the heart.' };
  const ours = sharesMatch(st.sharing.shareholders, heartVault, burnVault);
  if (!st.sharing.locked) return { status: 'waiting', reason: ours ? 'Shares are set; lock them to finish.' : 'Fee sharing is not locked yet: attach the heart.' };
  if (!ours) return refuse('Creator fees are already locked to other addresses. A locked split can never be changed.');
  if (st.heartExists) return { status: 'active', reason: 'The heart is beating.' };
  return { status: 'connected', reason: 'Fees are locked to the heart; init_heart starts it (Defib\'s crank does it within minutes).' };
}

/** Who may sign the attach right now: null = `wallet` may, else the reason it may not. */
export function attachAuthorityError(st: PumpFeeState, wallet: string): string | null {
  if (st.sharing?.locked) return 'The fee split of this coin is already locked.';
  if (st.sharing) return st.sharing.admin && st.sharing.admin !== wallet ? `Only the fee-sharing admin (${st.sharing.admin}) can lock it.` : null;
  return st.creator && st.creator !== wallet ? `Only the creator wallet (${st.creator}) can set the fee sharing.` : null;
}

/** Eligibility from chain only (no Defib server). */
export async function getEligibility(conn: Connection, mint: PublicKey | string, programId: PublicKey = DEFIB_PROGRAM_ID) {
  const p = heartPdas(mint, programId);
  const st = await readPumpFeeState(conn, mint, programId);
  const ev = evaluateHeart(st, p.heartVault.toBase58(), p.burnVault.toBase58());
  return {
    ...ev,
    eligible: ev.status !== 'refused',
    graduated: st.isPump ? st.complete : null,
    authority: ev.status === 'waiting' ? (st.sharing ? st.sharing.admin ?? null : st.creator ?? null) : null,
    shares: [{ address: p.heartVault.toBase58(), bps: HEART_BPS }, { address: p.burnVault.toBase58(), bps: BURN_BPS }],
    state: st,
  };
}
