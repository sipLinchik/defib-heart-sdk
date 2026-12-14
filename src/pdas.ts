import { feeSharingConfigPda } from '@pump-fun/pump-sdk';
import { PublicKey } from '@solana/web3.js';
import { ASSOCIATED_TOKEN_PROGRAM_ID, DEFIB_PROGRAM_ID, PUMP_PROGRAM_ID, TOKEN_2022_PROGRAM_ID } from './constants.js';

const pda = (seeds: (Buffer | Uint8Array)[], program: PublicKey) => PublicKey.findProgramAddressSync(seeds, program)[0];

export interface HeartPdas {
  /** Defib global config */
  config: PublicKey;
  /** burn vault (one for all coins): its 20% buys back and burns $DEFIB */
  burnVault: PublicKey;
  /** the coin's heart vault (SOL, or $DEFIB for coins quoted in $DEFIB): gets 80% of creator fees */
  heartVault: PublicKey;
  /** the coin's heart state account (capital, counters, volume) */
  heartState: PublicKey;
  /** heart vault's token account of the coin (tokens the heart holds) */
  heartTokenAccount: PublicKey;
  /** pump.fun fee sharing config of the coin */
  sharingConfig: PublicKey;
  /** pump.fun bonding curve of the coin */
  bondingCurve: PublicKey;
}

/** Every address that belongs to a coin's heart. Pure, no RPC. */
export function heartPdas(mint: PublicKey | string, programId: PublicKey = DEFIB_PROGRAM_ID): HeartPdas {
  const m = typeof mint === 'string' ? new PublicKey(mint) : mint;
  const heartVault = pda([Buffer.from('heart'), m.toBuffer()], programId);
  return {
    config: pda([Buffer.from('config')], programId),
    burnVault: pda([Buffer.from('burn')], programId),
    heartVault,
    heartState: pda([Buffer.from('heart_state'), m.toBuffer()], programId),
    heartTokenAccount: pda([heartVault.toBuffer(), TOKEN_2022_PROGRAM_ID.toBuffer(), m.toBuffer()], ASSOCIATED_TOKEN_PROGRAM_ID),
    sharingConfig: feeSharingConfigPda(m),
    bondingCurve: pda([Buffer.from('bonding-curve'), m.toBuffer()], PUMP_PROGRAM_ID),
  };
}
