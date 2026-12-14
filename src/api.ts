// Client for the Defib Open Heart API v1 (https://usedefib.com/api/v1, OpenAPI at /api/v1/openapi.json).
// No key needed. Works in Node 18+ and browsers (CORS is open).
import { VersionedTransaction } from '@solana/web3.js';
import { DEFAULT_API_URL } from './constants.js';

export type HeartKind = 'reborn' | 'launched' | 'connected';
export type Quote = 'SOL' | 'DEFIB';

export interface ApiCoin { mint: string; name: string; symbol: string; image: string }

export interface ApiHeart {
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
  accounts: { heartVault: string; heartState: string } | null;
  url: string;
}

export interface ApiTrade {
  sig: string;
  at: string;
  reason: 'DIP_BUY' | 'STRENGTH_SELL' | 'QUIET' | string;
  side: 'buy' | 'sell';
  solLamports: string;
  tokens: string;
  burned: string;
}

export interface ApiHeartDetail extends ApiHeart {
  counters: { dipBuys: number; strengthSells: number; quiet: number };
  latestTrades: ApiTrade[];
}

export interface ApiEligibility {
  mint: string;
  eligible: boolean;
  status: 'refused' | 'waiting' | 'connected' | 'active';
  reason: string;
  heartVault: string;
  burnVault: string;
  shares: { address: string; bps: number }[];
  graduated: boolean | null;
  authority?: string | null;
}

export interface ApiAttach {
  /** base64 v0 transaction, unsigned (signer: `signer`) */
  transaction: string;
  mint: string;
  signer: string;
  steps: string[];
  heartVault: string;
  burnVault: string;
  shares: { address: string; bps: number }[];
}

export interface ApiLaunchRequest {
  creator: string;
  name: string;
  symbol: string;
  uri: string;
  buyLamports?: string | number | bigint;
  quote?: Quote;
}

export interface ApiLaunch {
  /** base64 v0 transaction, already signed by the new mint keypair; add the creator's signature */
  transaction: string;
  mint: string;
  quote: Quote;
  buyLamports: string;
  signers: string[];
  note?: string;
}

export class HeartApiError extends Error {
  constructor(message: string, readonly status: number) {
    super(message);
    this.name = 'HeartApiError';
  }
}

export class HeartApi {
  constructor(readonly baseUrl: string = DEFAULT_API_URL, private readonly fetchImpl: typeof fetch = globalThis.fetch) {}

  private async req<T>(method: 'GET' | 'POST', path: string, body?: unknown): Promise<T> {
    const r = await this.fetchImpl(`${this.baseUrl.replace(/\/+$/, '')}${path}`, {
      method,
      headers: body === undefined ? undefined : { 'content-type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body, (_k, v) => (typeof v === 'bigint' ? v.toString() : v)),
    });
    const text = await r.text();
    let json: unknown = null;
    try {
      json = text ? JSON.parse(text) : null;
    } catch {
      json = null;
    }
    if (!r.ok) throw new HeartApiError((json as { error?: string } | null)?.error ?? `HTTP ${r.status}`, r.status);
    return json as T;
  }

  /** Every heart: reborn by Defib, launched with a heart, or connected existing coins. */
  hearts(): Promise<{ hearts: ApiHeart[]; count: number; updatedAt: string }> {
    return this.req('GET', '/hearts');
  }
  /** One heart with counters and the latest trades (404 → HeartApiError status 404). */
  heart(mint: string): Promise<ApiHeartDetail> {
    return this.req('GET', `/hearts/${encodeURIComponent(mint)}`);
  }
  /** Heart trades, newest first. Pass `next` from the previous page as `before`. */
  trades(mint: string, opts: { before?: string; limit?: number } = {}): Promise<{ mint: string; trades: ApiTrade[]; next: string | null }> {
    const q = new URLSearchParams();
    if (opts.before) q.set('before', opts.before);
    if (opts.limit) q.set('limit', String(opts.limit));
    const qs = q.toString();
    return this.req('GET', `/hearts/${encodeURIComponent(mint)}/trades${qs ? `?${qs}` : ''}`);
  }
  /** Can this coin get a heart (status / reason / the exact shares). */
  eligibility(mint: string): Promise<ApiEligibility> {
    return this.req('GET', `/hearts/${encodeURIComponent(mint)}/eligibility`);
  }
  /** Unsigned, simulated attach transaction for the coin's creator. */
  attach(args: { mint: string; creator: string }): Promise<ApiAttach> {
    return this.req('POST', '/hearts/attach', args);
  }
  /** Launch-with-heart transaction, partially signed by a fresh mint keypair. */
  launch(args: ApiLaunchRequest): Promise<ApiLaunch> {
    return this.req('POST', '/launch', args);
  }
  /** OpenAPI 3.1 document. */
  openapi(): Promise<Record<string, unknown>> {
    return this.req('GET', '/openapi.json');
  }
}

/** Default client for https://usedefib.com/api/v1. */
export const api = new HeartApi();

/** Decode a base64 transaction from the API, ready to sign (`tx.sign([...])` or a wallet adapter). */
export function decodeTransaction(base64: string): VersionedTransaction {
  const bin = typeof Buffer !== 'undefined' ? Buffer.from(base64, 'base64') : Uint8Array.from(atob(base64), (c) => c.charCodeAt(0));
  return VersionedTransaction.deserialize(bin);
}
