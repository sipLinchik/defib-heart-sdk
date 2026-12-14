import { PublicKey } from '@solana/web3.js';

/** Defib program on Solana mainnet (verified build: github.com/sipLinchik/defib-program). */
export const DEFIB_PROGRAM_ID = new PublicKey('H1XTqTjK77vksJzKRXPivJMGMfwwPbhHJRRBrFM7C2tP');
/** $DEFIB mint (pump.fun). Coins can be launched quoted in it. */
export const DEFIB_MINT = new PublicKey('Arm4NZeGGviwMZSWwUEU1UmSVyeYMDGtkFE9CvmLpump');

export const PUMP_PROGRAM_ID = new PublicKey('6EF8rrecthR5Dkzon8Nwu78hRvfCKubJ14M5uBEwF6P');
export const TOKEN_2022_PROGRAM_ID = new PublicKey('TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb');
export const ASSOCIATED_TOKEN_PROGRAM_ID = new PublicKey('ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL');
export const NATIVE_MINT = new PublicKey('So11111111111111111111111111111111111111112');

/**
 * Public address lookup tables Defib keeps on mainnet. They hold the pump.fun / Defib accounts that do not depend on the
 * user or the coin, so a launch (or an attach on a graduated coin) fits one transaction. Anyone can use them.
 */
export const LOOKUP_TABLES = {
  launch: new PublicKey('3i28bkU7vLXhdCuBuFTvDXB6JiBCKWoptg1cxxEniNR4'),
  launchQuotedInDefib: new PublicKey('67bfZrQiA8hy9yF6ud29faUinvpYYVx7pECJoDjZraRP'),
} as const;

/** The only fee split the program accepts, in this order: heart vault 80%, burn vault 20%. Locked forever. */
export const HEART_BPS = 8_000;
export const BURN_BPS = 2_000;

export const DEFAULT_API_URL = 'https://usedefib.com/api/v1';

/** Instruction tags of the Defib program used here. */
export const IX_INIT_HEART = 10;
/** Max serialized transaction size on Solana. */
export const MAX_TX_BYTES = 1232;
