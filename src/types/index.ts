/**
 * Core type definitions for the Trading Bot Platform
 */

// ============================================================================
// Candle & Market Data
// ============================================================================

export interface Candle {
  timestamp: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
}

// ============================================================================
// Indicator Results
// ============================================================================

export interface MFIResult {
  value: number;
  timestamp: number;
}

export interface ATRResult {
  value: number;
  timestamp: number;
}

export interface TCF2Result {
  line1: number;
  line2: number;
  timestamp: number;
}

export interface KPSSResult {
  value: number;
  signal: number;
  timestamp: number;
}

export interface TDFIResult {
  value: number;
  timestamp: number;
}

export interface DSSMOMResult {
  dss: number;
  signal: number;
  timestamp: number;
}

// Generic indicator result type
export type IndicatorResult =
  | MFIResult
  | ATRResult
  | TCF2Result
  | KPSSResult
  | TDFIResult
  | DSSMOMResult;

// ============================================================================
// Signals
// ============================================================================

export type SignalType = 'LONG' | 'SHORT' | 'NONE';

export interface Signal {
  type: SignalType;
  timestamp: number;
  price: number;
  mfi: number;
  atr: number;
  indicator?: string;
  indicatorValue?: number;
}

export interface AssetSignal extends Signal {
  asset: string;
}

// ============================================================================
// Positions
// ============================================================================

// Leg types.
//   TP / RUNNER  — legacy leg types for the take-profit + trailing-stop model.
//   TRADE / HOLD — leg types for the two-leg hold/trade position model. A TRADE
//                  leg takes profit at target; a HOLD leg is an accumulation leg
//                  that a consumer never sells and retires (see LegStatus.RETIRED).
// The library only defines these labels and the mechanisms to move between them
// (graduateLeg/retireLeg). Whether a leg is ever sold, stopped out or graduated is
// consumer policy, not library behaviour.
export type LegType = 'TP' | 'RUNNER' | 'TRADE' | 'HOLD';

// Leg lifecycle states.
//   OPEN    — live in the bot.
//   CLOSED  — sold; a close price and realised P&L are booked.
//   RETIRED — left the bot but still owned by the operator. NOT a sale: a retired
//             leg carries no close price and must never appear in realised P&L.
export type LegStatus = 'OPEN' | 'CLOSED' | 'RETIRED';

export interface PositionLeg {
  id: string;
  positionId?: string;       // Shared ID for multi-leg positions
  type: LegType;
  entryPrice: number;
  quantity: number;
  entryTime: number;
  targetPrice?: number;      // TP / TRADE leg only
  trailingStop?: number;     // RUNNER leg only
  highestPrice?: number;     // RUNNER leg tracking
  status: LegStatus;
  closePrice?: number;
  closeTime?: number;
  closeReason?: string;
  /** A sale may have landed. Do not resubmit or retire until reconciled. */
  closePending?: { signature?: string; reason: string; since: number };
  /** Confirmed entry transaction, retained by consumers for ordered wallet reconciliation. */
  entrySignature?: string;
  retireTime?: number;       // RETIRED leg: when it left the bot (no sale)
  retireReason?: string;     // RETIRED leg: why it was retired
  graduatedFrom?: LegType;   // HOLD leg produced by graduateLeg: its original type
  graduatedAt?: number;      // HOLD leg produced by graduateLeg: when it graduated
  asset?: string;            // For multi-asset bots
  mint?: string;             // Mint actually bought, recorded at fill (BUG-025)
  decimals?: number;         // That mint's real decimals, recorded at fill (BUG-026)
  /** @deprecated Legacy name from the BTC-only era. Read for old state; write `mint`. */
  btcMint?: string;
}

export interface AssetPositions {
  asset: string;
  openLegs: PositionLeg[];
  lastSignalTime: number;
  lastTradeTime: number;
}

// ============================================================================
// Bot State
// ============================================================================

export interface BotState {
  lastProcessedCandleTime: number;
  lastTradeTime: number;
  openLegs: PositionLeg[];
  totalTradesToday: number;
  lastDayReset: string;      // ISO date string
}

export interface MultiAssetBotState {
  lastProcessedCandleTime: number;
  lastDayReset: string;
  assetPositions: AssetPositions[];
}

// ============================================================================
// Configuration
// ============================================================================

export interface AssetConfig {
  symbol: string;
  name: string;
  binanceSymbol: string;
  solanaMint?: string;
  solanaDecimals?: number;   // Real decimals for solanaMint (9 wSOL, 6 JUP, 8 wETH/WBTC)
  tradeLegUsdc: number;
  enabled: boolean;
}

export interface IndicatorConfig {
  type: 'mfi' | 'tcf2' | 'kpss' | 'tdfi' | 'dssmom';
  params: Record<string, number>;
}

export interface PositionConfig {
  tradeLegUsdc: number;
  atrTpMultiplier: number;
  atrTrailMultiplier: number;
  breakEvenLockMultiplier: number;
}

export interface RiskConfig {
  maxDailyLossPct: number;
  maxConsecutiveLosses: number;
  maxDailyTrades: number;
  maxPositionsPerAsset?: number;
  maxTotalPositions?: number;
  minTimeBetweenTradesMs?: number;
}

export interface ContinuousModeConfig {
  enabled: boolean;
  executionOffsetMinutes: number;
  checkIntervalMinutes: number;
}

export interface BotConfig {
  botId: string;
  timeframe: '1h' | '4h' | '1d';
  paperMode: boolean;
  liveTradingEnabled: boolean;

  indicator: IndicatorConfig;
  position: PositionConfig;
  risk: RiskConfig;

  assets?: AssetConfig[];
  continuous?: ContinuousModeConfig;

  // File paths (optional, can be derived)
  stateFile?: string;
  logFile?: string;
  errorLogFile?: string;
  csvDir?: string;
}

export interface PlatformConfig {
  // Solana RPC
  solanaRpcUrl: string;
  solanaRpcBackup?: string;

  // Wallet
  walletSecretKey: string;

  // Token mints
  tokens: {
    usdc: string;
    cbBtc?: string;
    wbtc?: string;
  };

  // Execution settings
  slippageBps?: number;          // default: 50
  maxPriceImpactBps?: number;    // default: 100

  // Data source
  candleSource?: string;         // default: 'binance'
}

// ============================================================================
// Execution / Trading
// ============================================================================

export interface QuoteResponse {
  inputMint: string;
  outputMint: string;
  inAmount: string;
  outAmount: string;
  /** A fraction, as Jupiter reports it: 0.01 is 1%. */
  priceImpactPct: number;
  route: unknown;
}

export interface SwapResult {
  success: boolean;
  signature?: string;
  error?: string;
  inputAmount: number;
  outputAmount: number;
  executionPrice: number;
}

/** A close is successful only when execution and the received amount are known. */
export interface CloseLegOptions {
  /** Consumer policy: do not execute below this USDC output (before native transaction fees). */
  minOutputUsdc?: number;
  /** Called after signing and before the first send; a throw abandons the sale unsent. */
  onSubmit?: (evidence: { signature: string; recentBlockhash?: string; mint: string; decimals: number }) => void | Promise<void>;
}

export type CloseLegResult =
  | {
      success: true;
      signature?: string;
      inputAmount: number;
      outputAmount: number;
      executionPrice: number;
      executedAt: number;
      /** Native network fee, paid in SOL on top of the USDC result. */
      networkFeeLamports?: number;
    }
  | { success: false; error: string; signature?: string; unresolved?: boolean };

export interface BalanceInfo {
  usdc: number;
  btc: number;
  canTrade: boolean;
  reason?: string;
}

export interface TradeResult {
  success: boolean;
  legs?: PositionLeg[];
  error?: string;
  swapResult?: SwapResult;
}

// ============================================================================
// Dashboard / API
// ============================================================================

export interface BotRegistryEntry {
  id: string;
  name: string;
  indicator: string;
  timeframe: string;
  stateFile: string;
  logFile: string;
  serviceName: string;
  csvDir?: string;
}

export interface DashboardConfig {
  port: number;
  botsFile: string;
  stateDir: string;
  logsDir: string;
  csvDir: string;
  jwtSecret: string;
  adminPasswordHash: string;
  corsOrigins: string[];
  servicePrefix?: string;
}

// ============================================================================
// Logger Interface
// ============================================================================

export interface Logger {
  info(message: string, ...args: any[]): void;
  warn(message: string, ...args: any[]): void;
  error(message: string, ...args: any[]): void;
  debug?(message: string, ...args: any[]): void;
}
