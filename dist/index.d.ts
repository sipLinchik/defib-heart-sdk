import { PublicKey, Connection, TransactionInstruction, AddressLookupTableAccount, VersionedTransaction } from '@solana/web3.js';

/** Defib program on Solana mainnet (verified build: github.com/sipLinchik/defib-program). */
declare const DEFIB_PROGRAM_ID: PublicKey;
/** $DEFIB mint (pump.fun). Coins can be launched quoted in it. */
declare const DEFIB_MINT: PublicKey;
declare const PUMP_PROGRAM_ID: PublicKey;
declare const TOKEN_2022_PROGRAM_ID: PublicKey;
declare const ASSOCIATED_TOKEN_PROGRAM_ID: PublicKey;
declare const NATIVE_MINT: PublicKey;
/**
 * Public address lookup tables Defib keeps on mainnet. They hold the pump.fun / Defib accounts that do not depend on the
 * user or the coin, so a launch (or an attach on a graduated coin) fits one transaction. Anyone can use them.
 */
declare const LOOKUP_TABLES: {
    readonly launch: PublicKey;
    readonly launchQuotedInDefib: PublicKey;
};
/** The only fee split the program accepts, in this order: heart vault 80%, burn vault 20%. Locked forever. */
declare const HEART_BPS = 8000;
declare const BURN_BPS = 2000;
declare const DEFAULT_API_URL = "https://usedefib.com/api/v1";
/** Instruction tags of the Defib program used here. */
declare const IX_INIT_HEART = 10;
/** Max serialized transaction size on Solana. */
declare const MAX_TX_BYTES = 1232;

interface HeartPdas {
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
declare function heartPdas(mint: PublicKey | string, programId?: PublicKey): HeartPdas;

/** Decoded heart state account. Amounts are in the coin's quote: lamports for SOL coins, raw $DEFIB for $DEFIB coins. */
interface HeartState {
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
declare const HEART_STATE_TAG = 211;
/** Decode a heart state account's data. Throws if it is not one. */
declare function decodeHeartState(data: Uint8Array): HeartState;
interface Heart extends HeartState {
    heartState: PublicKey;
    heartVault: PublicKey;
    /** lamports in the heart vault (for SOL coins: the heart's balance incl. rent) */
    vaultLamports: bigint;
}
/** Read a coin's heart from chain. Returns null when the coin has no heart. */
declare function getHeart(conn: Connection, mint: PublicKey | string, programId?: PublicKey): Promise<Heart | null>;

interface PumpFeeState {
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
    sharing: {
        locked: boolean;
        admin?: string;
        shareholders: {
            address: string;
            shareBps: number;
        }[];
    } | null;
    heartExists: boolean;
}
type HeartStatus = 'refused' | 'waiting' | 'connected' | 'active';
/** Read everything that decides whether a coin can get a heart (4 accounts, one RPC call). */
declare function readPumpFeeState(conn: Connection, mint: PublicKey | string, programId?: PublicKey): Promise<PumpFeeState>;
declare function sharesMatch(shareholders: {
    address: string;
    shareBps: number;
}[], heartVault: string, burnVault: string): boolean;
/** Status + a human-readable reason. `waiting` = attachable now (attachHeartIxs). */
declare function evaluateHeart(st: PumpFeeState, heartVault: string, burnVault: string): {
    status: HeartStatus;
    reason: string;
};
/** Who may sign the attach right now: null = `wallet` may, else the reason it may not. */
declare function attachAuthorityError(st: PumpFeeState, wallet: string): string | null;
/** Eligibility from chain only (no Defib server). */
declare function getEligibility(conn: Connection, mint: PublicKey | string, programId?: PublicKey): Promise<{
    eligible: boolean;
    graduated: boolean | null;
    authority: string | null;
    shares: {
        address: string;
        bps: number;
    }[];
    state: PumpFeeState;
    status: HeartStatus;
    reason: string;
}>;

declare class HeartError extends Error {
    readonly status?: HeartStatus | undefined;
    readonly logs?: string[] | undefined;
    constructor(message: string, status?: HeartStatus | undefined, logs?: string[] | undefined);
}
/** Defib init_heart: permissionless once the coin's fee sharing is locked to [heart 80, burn 20]. `payer` pays the rent. */
declare function initHeartIx(payer: PublicKey, mint: PublicKey, programId?: PublicKey): TransactionInstruction;
interface AttachArgs {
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
interface AttachResult {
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
declare function attachHeartIxs(conn: Connection, a: AttachArgs): Promise<AttachResult>;
interface LaunchArgs {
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
declare function firstBuyTokens(lam: bigint): bigint;
/**
 * Instructions of a new pump.fun coin with its own heart from the first block:
 * create_v2 → fee sharing → [heart 80 / burn 20] locked → [ATA + first buy] → init_heart.
 * Use `buildTransaction` (it adds Defib's public lookup table so this fits one transaction) and sign with creator + mint.
 */
declare function launchWithHeartIxs(conn: Connection, a: LaunchArgs): Promise<TransactionInstruction[]>;
/** Fetch address lookup tables (missing ones are skipped). */
declare function loadLookupTables(conn: Connection, addresses: PublicKey[]): Promise<AddressLookupTableAccount[]>;
/**
 * v0 transaction for `payer` with Defib's public lookup tables (or your own). Unsigned: sign with the payer
 * (and the mint keypair for a launch), then send.
 */
declare function buildTransaction(conn: Connection, payer: PublicKey, instructions: TransactionInstruction[], opts?: {
    lookupTables?: AddressLookupTableAccount[];
    blockhash?: string;
}): Promise<VersionedTransaction>;

type HeartKind = 'reborn' | 'launched' | 'connected';
type Quote = 'SOL' | 'DEFIB';
interface ApiCoin {
    mint: string;
    name: string;
    symbol: string;
    image: string;
}
interface ApiHeart {
    mint: string;
    name: string;
    symbol: string;
    image: string;
    status: HeartKind;
    since: string | null;
    /** unit of the amounts: lamports for SOL, raw $DEFIB (6 decimals) for DEFIB */
    quote: Quote;
    vaultLamports: string;
    tokens: string;
    heartVolumeLamports: string;
    traderVolumeLamports: string;
    trades: number;
    burnedTokens: string;
    lastTradeAt: string | null;
    mcapUsd: number | null;
    original: ApiCoin | null;
    accounts: {
        heartVault: string;
        heartState: string;
    } | null;
    url: string;
}
interface ApiTrade {
    sig: string;
    at: string;
    reason: 'DIP_BUY' | 'STRENGTH_SELL' | 'QUIET' | string;
    side: 'buy' | 'sell';
    solLamports: string;
    tokens: string;
    burned: string;
}
interface ApiHeartDetail extends ApiHeart {
    counters: {
        dipBuys: number;
        strengthSells: number;
        quiet: number;
    };
    latestTrades: ApiTrade[];
}
interface ApiEligibility {
    mint: string;
    eligible: boolean;
    status: 'refused' | 'waiting' | 'connected' | 'active';
    reason: string;
    heartVault: string;
    burnVault: string;
    shares: {
        address: string;
        bps: number;
    }[];
    graduated: boolean | null;
    authority?: string | null;
}
interface ApiAttach {
    /** base64 v0 transaction, unsigned (signer: `signer`) */
    transaction: string;
    mint: string;
    signer: string;
    steps: string[];
    heartVault: string;
    burnVault: string;
    shares: {
        address: string;
        bps: number;
    }[];
}
interface ApiLaunchRequest {
    creator: string;
    name: string;
    symbol: string;
    uri: string;
    buyLamports?: string | number | bigint;
    quote?: Quote;
}
interface ApiLaunch {
    /** base64 v0 transaction, already signed by the new mint keypair; add the creator's signature */
    transaction: string;
    mint: string;
    quote: Quote;
    buyLamports: string;
    signers: string[];
    note?: string;
}
declare class HeartApiError extends Error {
    readonly status: number;
    constructor(message: string, status: number);
}
declare class HeartApi {
    readonly baseUrl: string;
    private readonly fetchImpl;
    constructor(baseUrl?: string, fetchImpl?: typeof fetch);
    private req;
    /** Every heart: reborn by Defib, launched with a heart, or connected existing coins. */
    hearts(): Promise<{
        hearts: ApiHeart[];
        count: number;
        updatedAt: string;
    }>;
    /** One heart with counters and the latest trades (404 → HeartApiError status 404). */
    heart(mint: string): Promise<ApiHeartDetail>;
    /** Heart trades, newest first. Pass `next` from the previous page as `before`. */
    trades(mint: string, opts?: {
        before?: string;
        limit?: number;
    }): Promise<{
        mint: string;
        trades: ApiTrade[];
        next: string | null;
    }>;
    /** Can this coin get a heart (status / reason / the exact shares). */
    eligibility(mint: string): Promise<ApiEligibility>;
    /** Unsigned, simulated attach transaction for the coin's creator. */
    attach(args: {
        mint: string;
        creator: string;
    }): Promise<ApiAttach>;
    /** Launch-with-heart transaction, partially signed by a fresh mint keypair. */
    launch(args: ApiLaunchRequest): Promise<ApiLaunch>;
    /** OpenAPI 3.1 document. */
    openapi(): Promise<Record<string, unknown>>;
}
/** Default client for https://usedefib.com/api/v1. */
declare const api: HeartApi;
/** Decode a base64 transaction from the API, ready to sign (`tx.sign([...])` or a wallet adapter). */
declare function decodeTransaction(base64: string): VersionedTransaction;

export { ASSOCIATED_TOKEN_PROGRAM_ID, type ApiAttach, type ApiCoin, type ApiEligibility, type ApiHeart, type ApiHeartDetail, type ApiLaunch, type ApiLaunchRequest, type ApiTrade, type AttachArgs, type AttachResult, BURN_BPS, DEFAULT_API_URL, DEFIB_MINT, DEFIB_PROGRAM_ID, HEART_BPS, HEART_STATE_TAG, type Heart, HeartApi, HeartApiError, HeartError, type HeartKind, type HeartPdas, type HeartState, type HeartStatus, IX_INIT_HEART, LOOKUP_TABLES, type LaunchArgs, MAX_TX_BYTES, NATIVE_MINT, PUMP_PROGRAM_ID, type PumpFeeState, type Quote, TOKEN_2022_PROGRAM_ID, api, attachAuthorityError, attachHeartIxs, buildTransaction, decodeHeartState, decodeTransaction, evaluateHeart, firstBuyTokens, getEligibility, getHeart, heartPdas, initHeartIx, launchWithHeartIxs, loadLookupTables, readPumpFeeState, sharesMatch };
