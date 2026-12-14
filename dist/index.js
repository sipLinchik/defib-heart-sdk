// src/constants.ts
import { PublicKey } from "@solana/web3.js";
var DEFIB_PROGRAM_ID = new PublicKey("H1XTqTjK77vksJzKRXPivJMGMfwwPbhHJRRBrFM7C2tP");
var DEFIB_MINT = new PublicKey("Arm4NZeGGviwMZSWwUEU1UmSVyeYMDGtkFE9CvmLpump");
var PUMP_PROGRAM_ID = new PublicKey("6EF8rrecthR5Dkzon8Nwu78hRvfCKubJ14M5uBEwF6P");
var TOKEN_2022_PROGRAM_ID = new PublicKey("TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb");
var ASSOCIATED_TOKEN_PROGRAM_ID = new PublicKey("ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL");
var NATIVE_MINT = new PublicKey("So11111111111111111111111111111111111111112");
var LOOKUP_TABLES = {
  launch: new PublicKey("3i28bkU7vLXhdCuBuFTvDXB6JiBCKWoptg1cxxEniNR4"),
  launchQuotedInDefib: new PublicKey("67bfZrQiA8hy9yF6ud29faUinvpYYVx7pECJoDjZraRP")
};
var HEART_BPS = 8e3;
var BURN_BPS = 2e3;
var DEFAULT_API_URL = "https://usedefib.com/api/v1";
var IX_INIT_HEART = 10;
var MAX_TX_BYTES = 1232;

// src/pdas.ts
import { feeSharingConfigPda } from "@pump-fun/pump-sdk";
import { PublicKey as PublicKey2 } from "@solana/web3.js";
var pda = (seeds, program) => PublicKey2.findProgramAddressSync(seeds, program)[0];
function heartPdas(mint, programId = DEFIB_PROGRAM_ID) {
  const m = typeof mint === "string" ? new PublicKey2(mint) : mint;
  const heartVault = pda([Buffer.from("heart"), m.toBuffer()], programId);
  return {
    config: pda([Buffer.from("config")], programId),
    burnVault: pda([Buffer.from("burn")], programId),
    heartVault,
    heartState: pda([Buffer.from("heart_state"), m.toBuffer()], programId),
    heartTokenAccount: pda([heartVault.toBuffer(), TOKEN_2022_PROGRAM_ID.toBuffer(), m.toBuffer()], ASSOCIATED_TOKEN_PROGRAM_ID),
    sharingConfig: feeSharingConfigPda(m),
    bondingCurve: pda([Buffer.from("bonding-curve"), m.toBuffer()], PUMP_PROGRAM_ID)
  };
}

// src/state.ts
import { PublicKey as PublicKey3 } from "@solana/web3.js";
var HEART_STATE_TAG = 211;
function decodeHeartState(data) {
  const d = Buffer.from(data);
  if (d.length < 139 || d[0] !== HEART_STATE_TAG) throw new Error("not a Defib heart state account");
  const u128 = (o) => d.readBigUInt64LE(o) + (d.readBigUInt64LE(o + 8) << 64n);
  return {
    mint: new PublicKey3(d.subarray(3, 35)),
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
    crankComp: d.readBigUInt64LE(131)
  };
}
async function getHeart(conn, mint, programId = DEFIB_PROGRAM_ID) {
  const p = heartPdas(mint, programId);
  const [state, vault] = await conn.getMultipleAccountsInfo([p.heartState, p.heartVault], "confirmed");
  if (!state || !state.owner.equals(programId)) return null;
  return { ...decodeHeartState(state.data), heartState: p.heartState, heartVault: p.heartVault, vaultLamports: BigInt(vault?.lamports ?? 0) };
}

// src/eligibility.ts
import { PumpSdk, feeSharingConfigPda as feeSharingConfigPda2 } from "@pump-fun/pump-sdk";
import { PublicKey as PublicKey4 } from "@solana/web3.js";
var sdk = new PumpSdk();
async function readPumpFeeState(conn, mint, programId = DEFIB_PROGRAM_ID) {
  const m = typeof mint === "string" ? new PublicKey4(mint) : mint;
  const p = heartPdas(m, programId);
  const [curve, sharing, heart, mintAcc] = await conn.getMultipleAccountsInfo([p.bondingCurve, feeSharingConfigPda2(m), p.heartState, m], "confirmed");
  const isPump = !!curve && curve.owner.equals(PUMP_PROGRAM_ID);
  const st = { isPump, complete: false, sharing: null, heartExists: !!heart && heart.owner.equals(programId) };
  if (mintAcc) st.token2022 = mintAcc.owner.equals(TOKEN_2022_PROGRAM_ID);
  if (isPump && curve) {
    const bc = sdk.decodeBondingCurve(curve);
    st.complete = !!bc.complete;
    st.mayhem = !!bc.isMayhemMode;
    st.cashback = !!bc.isCashbackCoin;
    st.holderReward = !!bc.isHolderReward;
    const q = bc.quoteMint ? bc.quoteMint.toBase58() : null;
    st.quoteSol = !q || q === PublicKey4.default.toBase58() || q === NATIVE_MINT.toBase58();
    st.creator = bc.creator?.toBase58();
  }
  if (sharing) {
    const sc = sdk.decodeSharingConfig(sharing);
    st.sharing = { locked: !!sc.adminRevoked, admin: sc.admin.toBase58(), shareholders: sc.shareholders.map((s) => ({ address: s.address.toBase58(), shareBps: s.shareBps })) };
  }
  return st;
}
function sharesMatch(shareholders, heartVault, burnVault) {
  return shareholders.length === 2 && shareholders[0].address === heartVault && shareholders[0].shareBps === HEART_BPS && shareholders[1].address === burnVault && shareholders[1].shareBps === BURN_BPS;
}
function evaluateHeart(st, heartVault, burnVault) {
  const refuse = (reason) => ({ status: "refused", reason });
  if (!st.isPump) return refuse("Not a pump.fun coin: there is no pump.fun bonding curve for this address.");
  if (st.heartExists && st.sharing?.locked && sharesMatch(st.sharing.shareholders, heartVault, burnVault)) return { status: "active", reason: "The heart is beating." };
  if (st.token2022 === false) return refuse("Legacy SPL token mint: hearts work only with Token-2022 pump.fun coins.");
  if (st.quoteSol === false) return refuse("This coin is quoted in another token, not SOL.");
  if (st.cashback) return refuse("Cashback coin: creator fees go back to traders, a heart would never be funded.");
  if (st.holderReward) return refuse("Holder-reward coin: creator fees are paid out to holders, a heart would never be funded.");
  if (st.mayhem) return refuse("Mayhem-mode coins cannot get a heart yet.");
  if (!st.sharing) return { status: "waiting", reason: "No fee sharing yet: attach the heart." };
  const ours = sharesMatch(st.sharing.shareholders, heartVault, burnVault);
  if (!st.sharing.locked) return { status: "waiting", reason: ours ? "Shares are set; lock them to finish." : "Fee sharing is not locked yet: attach the heart." };
  if (!ours) return refuse("Creator fees are already locked to other addresses. A locked split can never be changed.");
  if (st.heartExists) return { status: "active", reason: "The heart is beating." };
  return { status: "connected", reason: "Fees are locked to the heart; init_heart starts it (Defib's crank does it within minutes)." };
}
function attachAuthorityError(st, wallet) {
  if (st.sharing?.locked) return "The fee split of this coin is already locked.";
  if (st.sharing) return st.sharing.admin && st.sharing.admin !== wallet ? `Only the fee-sharing admin (${st.sharing.admin}) can lock it.` : null;
  return st.creator && st.creator !== wallet ? `Only the creator wallet (${st.creator}) can set the fee sharing.` : null;
}
async function getEligibility(conn, mint, programId = DEFIB_PROGRAM_ID) {
  const p = heartPdas(mint, programId);
  const st = await readPumpFeeState(conn, mint, programId);
  const ev = evaluateHeart(st, p.heartVault.toBase58(), p.burnVault.toBase58());
  return {
    ...ev,
    eligible: ev.status !== "refused",
    graduated: st.isPump ? st.complete : null,
    authority: ev.status === "waiting" ? st.sharing ? st.sharing.admin ?? null : st.creator ?? null : null,
    shares: [{ address: p.heartVault.toBase58(), bps: HEART_BPS }, { address: p.burnVault.toBase58(), bps: BURN_BPS }],
    state: st
  };
}

// src/instructions.ts
import { GLOBAL_PDA, PumpSdk as PumpSdk2, bondingCurvePda, canonicalPumpPoolPda, feeSharingConfigPda as feeSharingConfigPda3 } from "@pump-fun/pump-sdk";
import {
  PublicKey as PublicKey5,
  SystemProgram,
  TransactionInstruction,
  TransactionMessage,
  VersionedTransaction
} from "@solana/web3.js";
import BN from "bn.js";
var sdk2 = new PumpSdk2();
var HeartError = class extends Error {
  constructor(message, status, logs) {
    super(message);
    this.status = status;
    this.logs = logs;
    this.name = "HeartError";
  }
};
function initHeartIx(payer, mint, programId = DEFIB_PROGRAM_ID) {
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
      { pubkey: SystemProgram.programId, isSigner: false, isWritable: false }
    ]
  });
}
function ataIdempotentIx(payer, owner, mint, tokenProgram) {
  const ata = PublicKey5.findProgramAddressSync([owner.toBuffer(), tokenProgram.toBuffer(), mint.toBuffer()], ASSOCIATED_TOKEN_PROGRAM_ID)[0];
  return new TransactionInstruction({
    programId: ASSOCIATED_TOKEN_PROGRAM_ID,
    data: Buffer.from([1]),
    keys: [
      { pubkey: payer, isSigner: true, isWritable: true },
      { pubkey: ata, isSigner: false, isWritable: true },
      { pubkey: owner, isSigner: false, isWritable: false },
      { pubkey: mint, isSigner: false, isWritable: false },
      { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
      { pubkey: tokenProgram, isSigner: false, isWritable: false }
    ]
  });
}
async function attachHeartIxs(conn, a) {
  const programId = a.programId ?? DEFIB_PROGRAM_ID;
  const m = new PublicKey5(a.mint), u = new PublicKey5(a.creator);
  const p = heartPdas(m, programId);
  const st = await readPumpFeeState(conn, m, programId);
  const ev = evaluateHeart(st, p.heartVault.toBase58(), p.burnVault.toBase58());
  if (ev.status === "active") throw new HeartError("This coin already has a Defib heart.", ev.status);
  if (ev.status === "refused") throw new HeartError(ev.reason, ev.status);
  const init = initHeartIx(u, m, programId);
  if (ev.status === "connected") return { instructions: [init], steps: ["init_heart"], status: ev.status };
  const deny = attachAuthorityError(st, u.toBase58());
  if (deny) throw new HeartError(deny, ev.status);
  const core = [];
  const steps = [];
  if (!st.sharing) {
    core.push(await sdk2.createFeeSharingConfig({ creator: u, mint: m, pool: st.complete ? canonicalPumpPoolPda(m) : null }));
    steps.push("create_fee_sharing_config");
  }
  core.push(await sdk2.updateFeeShares({
    authority: u,
    mint: m,
    bondingCurveComplete: st.complete,
    currentShareholders: st.sharing ? st.sharing.shareholders.map((s) => new PublicKey5(s.address)) : [u],
    newShareholders: [{ address: p.heartVault, shareBps: HEART_BPS }, { address: p.burnVault, shareBps: BURN_BPS }]
  }));
  core.push(init);
  steps.push("update_fee_shares (heart 80 / burn 20, locked)", "init_heart");
  const coinCreator = st.sharing ? feeSharingConfigPda3(m) : u;
  const sweeps = async () => {
    const ixs = [await sdk2.sweepCreatorFeeInstruction({ payer: u, mint: m, creator: coinCreator, quoteMint: NATIVE_MINT })];
    if (st.complete) ixs.push(await sdk2.sweepPoolCreatorFeeInstruction({ payer: u, mint: m, coinCreator, quoteMint: NATIVE_MINT }));
    return ixs;
  };
  const withSweep = async () => ({ instructions: [...await sweeps(), ...core], steps: ["sweep_creator_fees", ...steps], status: ev.status });
  const plain = { instructions: core, steps, status: ev.status };
  const mode = a.sweep ?? "auto";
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
async function simulate(conn, payer, ixs, luts) {
  let tx;
  try {
    tx = await buildTransaction(conn, payer, ixs, { lookupTables: luts });
  } catch (e) {
    return { ok: false, error: e.message, logs: [] };
  }
  const sim = await conn.simulateTransaction(tx, { sigVerify: false, replaceRecentBlockhash: true, commitment: "confirmed" });
  return { ok: !sim.value.err, error: JSON.stringify(sim.value.err), logs: sim.value.logs ?? [] };
}
function firstBuyTokens(lam) {
  const l = Number(lam);
  return BigInt(Math.floor(1073e12 * l / (3e10 + l) * 0.97));
}
async function launchWithHeartIxs(conn, a) {
  const programId = a.programId ?? DEFIB_PROGRAM_ID;
  const user = new PublicKey5(a.creator), mint = a.mint;
  const p = heartPdas(mint, programId);
  if (!a.name || Buffer.byteLength(a.name) > 32) throw new HeartError("name: 1..32 bytes");
  if (!a.symbol || Buffer.byteLength(a.symbol) > 10) throw new HeartError("symbol: 1..10 bytes");
  if (!a.uri || Buffer.byteLength(a.uri) > 200) throw new HeartError("uri: 1..200 bytes");
  const init = initHeartIx(user, mint, programId);
  if ((a.quote ?? "SOL") === "DEFIB") {
    const defibMint = DEFIB_MINT;
    const mintInfo = await conn.getAccountInfo(defibMint);
    if (!mintInfo) throw new HeartError("$DEFIB mint not found on this cluster");
    const qtp = mintInfo.owner;
    const curve = await conn.getAccountInfo(bondingCurvePda(defibMint));
    if (!curve) throw new HeartError("$DEFIB has no pump curve on this cluster");
    let pumpQuote = { chain: [] };
    if (sdk2.decodeBondingCurve(curve).complete) {
      const pool = canonicalPumpPoolPda(defibMint);
      const pi = await conn.getAccountInfo(pool);
      if (!pi) throw new HeartError("$DEFIB canonical pool not found");
      const o = 8 + 1 + 2 + 32 * 4;
      pumpQuote = { pool: { pool, baseVault: new PublicKey5(pi.data.subarray(o, o + 32)), quoteVault: new PublicKey5(pi.data.subarray(o + 32, o + 64)) }, chain: [] };
    }
    const create = await sdk2.createV2Instruction({
      mint,
      name: a.name,
      symbol: a.symbol,
      uri: a.uri,
      creator: user,
      user,
      mayhemMode: false,
      quoteMint: defibMint,
      quoteTokenProgram: qtp,
      pumpQuote
    });
    const cs = await sdk2.createFeeSharingConfig({ creator: user, mint, pool: null });
    const us = await sdk2.updateFeeSharesV2({
      authority: user,
      mint,
      currentShareholders: [user],
      quoteMint: defibMint,
      quoteTokenProgram: qtp,
      bondingCurveComplete: false,
      newShareholders: [{ address: p.heartVault, shareBps: HEART_BPS }, { address: p.burnVault, shareBps: BURN_BPS }]
    });
    const atas = [us.keys[7].pubkey, p.heartVault, p.burnVault].map((o) => ataIdempotentIx(user, o, defibMint, qtp));
    return [create, cs, ...atas, us, init];
  }
  const gi = await conn.getAccountInfo(GLOBAL_PDA, "confirmed");
  if (!gi) throw new HeartError("pump.fun Global not found on this cluster");
  const global = sdk2.decodeGlobal(gi);
  const ixs = [
    await sdk2.createV2Instruction({ mint, name: a.name, symbol: a.symbol, uri: a.uri, creator: user, user, mayhemMode: false }),
    await sdk2.createFeeSharingConfig({ creator: user, mint, pool: null }),
    await sdk2.updateFeeShares({
      authority: user,
      mint,
      bondingCurveComplete: false,
      currentShareholders: [user],
      newShareholders: [{ address: p.heartVault, shareBps: HEART_BPS }, { address: p.burnVault, shareBps: BURN_BPS }]
    })
  ];
  const buy = a.buyLamports ?? 0n;
  if (buy > 0n) {
    ixs.push(ataIdempotentIx(user, user, mint, TOKEN_2022_PROGRAM_ID));
    ixs.push(await sdk2.getBuyInstructionRaw({
      user,
      mint,
      creator: p.sharingConfig,
      amount: new BN(firstBuyTokens(buy).toString()),
      solAmount: new BN((buy * 103n / 100n).toString()),
      tokenProgram: TOKEN_2022_PROGRAM_ID,
      feeRecipient: global.feeRecipients[0],
      buybackFeeRecipient: global.buybackFeeRecipients[0]
    }));
  }
  ixs.push(init);
  return ixs;
}
async function loadLookupTables(conn, addresses) {
  const out = [];
  for (const a of addresses) {
    const r = await conn.getAddressLookupTable(a).catch(() => null);
    if (r?.value) out.push(r.value);
  }
  return out;
}
async function buildTransaction(conn, payer, instructions, opts = {}) {
  const luts = opts.lookupTables ?? await loadLookupTables(conn, [LOOKUP_TABLES.launch, LOOKUP_TABLES.launchQuotedInDefib]);
  const blockhash = opts.blockhash ?? (await conn.getLatestBlockhash("confirmed")).blockhash;
  const tx = new VersionedTransaction(new TransactionMessage({ payerKey: payer, recentBlockhash: blockhash, instructions }).compileToV0Message(luts));
  const size = tx.serialize().length;
  if (size > MAX_TX_BYTES) throw new HeartError(`transaction too large: ${size} bytes (max ${MAX_TX_BYTES})`);
  return tx;
}

// src/api.ts
import { VersionedTransaction as VersionedTransaction2 } from "@solana/web3.js";
var HeartApiError = class extends Error {
  constructor(message, status) {
    super(message);
    this.status = status;
    this.name = "HeartApiError";
  }
};
var HeartApi = class {
  constructor(baseUrl = DEFAULT_API_URL, fetchImpl = globalThis.fetch) {
    this.baseUrl = baseUrl;
    this.fetchImpl = fetchImpl;
  }
  async req(method, path, body) {
    const r = await this.fetchImpl(`${this.baseUrl.replace(/\/+$/, "")}${path}`, {
      method,
      headers: body === void 0 ? void 0 : { "content-type": "application/json" },
      body: body === void 0 ? void 0 : JSON.stringify(body, (_k, v) => typeof v === "bigint" ? v.toString() : v)
    });
    const text = await r.text();
    let json = null;
    try {
      json = text ? JSON.parse(text) : null;
    } catch {
      json = null;
    }
    if (!r.ok) throw new HeartApiError(json?.error ?? `HTTP ${r.status}`, r.status);
    return json;
  }
  /** Every heart: reborn by Defib, launched with a heart, or connected existing coins. */
  hearts() {
    return this.req("GET", "/hearts");
  }
  /** One heart with counters and the latest trades (404 → HeartApiError status 404). */
  heart(mint) {
    return this.req("GET", `/hearts/${encodeURIComponent(mint)}`);
  }
  /** Heart trades, newest first. Pass `next` from the previous page as `before`. */
  trades(mint, opts = {}) {
    const q = new URLSearchParams();
    if (opts.before) q.set("before", opts.before);
    if (opts.limit) q.set("limit", String(opts.limit));
    const qs = q.toString();
    return this.req("GET", `/hearts/${encodeURIComponent(mint)}/trades${qs ? `?${qs}` : ""}`);
  }
  /** Can this coin get a heart (status / reason / the exact shares). */
  eligibility(mint) {
    return this.req("GET", `/hearts/${encodeURIComponent(mint)}/eligibility`);
  }
  /** Unsigned, simulated attach transaction for the coin's creator. */
  attach(args) {
    return this.req("POST", "/hearts/attach", args);
  }
  /** Launch-with-heart transaction, partially signed by a fresh mint keypair. */
  launch(args) {
    return this.req("POST", "/launch", args);
  }
  /** OpenAPI 3.1 document. */
  openapi() {
    return this.req("GET", "/openapi.json");
  }
};
var api = new HeartApi();
function decodeTransaction(base64) {
  const bin = typeof Buffer !== "undefined" ? Buffer.from(base64, "base64") : Uint8Array.from(atob(base64), (c) => c.charCodeAt(0));
  return VersionedTransaction2.deserialize(bin);
}
export {
  ASSOCIATED_TOKEN_PROGRAM_ID,
  BURN_BPS,
  DEFAULT_API_URL,
  DEFIB_MINT,
  DEFIB_PROGRAM_ID,
  HEART_BPS,
  HEART_STATE_TAG,
  HeartApi,
  HeartApiError,
  HeartError,
  IX_INIT_HEART,
  LOOKUP_TABLES,
  MAX_TX_BYTES,
  NATIVE_MINT,
  PUMP_PROGRAM_ID,
  TOKEN_2022_PROGRAM_ID,
  api,
  attachAuthorityError,
  attachHeartIxs,
  buildTransaction,
  decodeHeartState,
  decodeTransaction,
  evaluateHeart,
  firstBuyTokens,
  getEligibility,
  getHeart,
  heartPdas,
  initHeartIx,
  launchWithHeartIxs,
  loadLookupTables,
  readPumpFeeState,
  sharesMatch
};
//# sourceMappingURL=index.js.map