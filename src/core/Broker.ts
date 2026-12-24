import type { Signal, PositionLeg, Candle, CloseLegResult, CloseLegOptions } from '../types';

/**
 * The asset a trade executes against.
 *
 * `openPosition` used to take no asset at all, so a live multi-asset bot bought
 * whatever the broker was configured for — BTC — regardless of which asset
 * signalled (BUG-025). `decimals` is carried alongside the mint because assuming
 * 8 mis-scales every asset that is not 8 (BUG-026).
 */
export interface TradeAsset {
  symbol?: string;
  mint: string;
  decimals: number;
}

/** Identity of a signed transaction, known before it is sent. */
export interface SubmissionEvidence {
  signature: string;
  recentBlockhash?: string;
  mint: string;
  decimals: number;
}

/**
 * Called after signing and before the first send, so the caller can store the
 * signature durably (BUG-046). If it throws, nothing has been sent and the order
 * is abandoned as a definite failure.
 */
export type SubmissionHook = (evidence: SubmissionEvidence) => void | Promise<void>;

export interface OpenPositionOptions {
  onSubmit?: SubmissionHook;
}

/**
 * Broker Interface
 *
 * Defines the contract for trade execution brokers.
 * Implementations include PaperBroker (simulated) and LiveBroker (real trades).
 */
export interface Broker {
  /**
   * Open a new position based on a signal
   *
   * @param signal - Trading signal (must be LONG for opening)
   * @param candle - Current candle for price reference
   * @returns Array of position legs created, or null if failed
   */
  openPosition(
    signal: Signal,
    candle: Candle,
    asset?: TradeAsset,
    options?: OpenPositionOptions
  ): Promise<PositionLeg[] | null>;

  /**
   * Close a specific position leg
   *
   * @param leg - Position leg to close
   * @param candle - Current candle for price reference
   * @param reason - Reason for closing
   * @returns Explicit confirmed execution, failure, or unresolved outcome; never void.
   */
  closeLeg(leg: PositionLeg, candle: Candle, reason: string, options?: CloseLegOptions): Promise<CloseLegResult>;

  /**
   * Update positions and close any that hit targets/stops
   *
   * @param legs - Array of position legs to update
   * @param candle - Current candle for price reference
   * @param currentATR - Current ATR value
   * @returns Updated array of legs
   */
  updateAndClosePositions(
    legs: PositionLeg[],
    candle: Candle,
    currentATR: number
  ): Promise<PositionLeg[]>;

  /**
   * Close all runner legs on trim signal
   *
   * @param legs - Array of position legs
   * @param signal - SHORT signal for trimming
   * @param candle - Current candle for price reference
   * @returns Updated array of legs
   */
  trimRunners(
    legs: PositionLeg[],
    signal: Signal,
    candle: Candle
  ): Promise<PositionLeg[]>;

  /**
   * Get current portfolio value
   *
   * @param currentPrice - Current asset price
   * @returns Portfolio value in USDC
   */
  getPortfolioValue(currentPrice: number): Promise<number>;

  /**
   * Get account summary for logging
   *
   * @param currentPrice - Current asset price
   * @returns Human-readable summary string
   */
  getSummary(currentPrice: number): Promise<string>;
}

/**
 * Account state interface for paper trading
 */
export interface PaperAccount {
  usdcBalance: number;
  btcBalance: number;
  initialCapital: number;
  totalDeposited: number;
  totalWithdrawn: number;
}

/**
 * Paper trade execution record
 */
export interface PaperTradeExecution {
  timestamp: number;
  signal: Signal;
  action: 'OPEN_POSITION' | 'CLOSE_TP' | 'CLOSE_RUNNER' | 'TRIM_RUNNERS';
  price: number;
  usdcAmount?: number;
  btcAmount?: number;
  slippage: number;
  legs?: PositionLeg[];
}

/**
 * Paper broker configuration
 */
export interface PaperBrokerConfig {
  initialUsdcBalance: number;
  initialBtcBalance: number;
  slippageBps: number;
  tradeLegUsdc: number;
  atrTpMultiplier?: number;
  atrTrailMultiplier?: number;
  breakEvenLockMultiplier?: number;
}

/**
 * Live broker configuration
 */
export interface LiveBrokerConfig {
  rpcUrl: string;
  walletSecretKey: string;
  usdcMint: string;
  cbBtcMint?: string;
  wbtcMint: string;
  slippageBps: number;
  maxPriceImpactBps: number;
  tradeLegUsdc: number;
  atrTpMultiplier: number;
  atrTrailMultiplier: number;
  /** BTC-only sell floor; see `BalanceConfig.minBtcBalance` (BUG-032). */
  minBtcBalance: number;
  /** Optional per-asset sell floor by symbol; see `BalanceConfig.minAssetBalance`. */
  minAssetBalance?: Record<string, number>;
  minUsdcReserve: number;
  /** Native SOL kept for network fees; see `BalanceConfig.minNativeSolReserve` (BUG-045). */
  minNativeSolReserve?: number;
}
