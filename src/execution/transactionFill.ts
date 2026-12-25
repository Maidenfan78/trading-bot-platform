import type { Connection, PublicKey, TokenBalance, VersionedTransactionResponse } from '@solana/web3.js';
import { WSOL_MINT } from '../solana/mints';

export interface ConfirmedBuyFill {
  /** Token units actually received by the wallet in this transaction. */
  quantity: number;
  usdcSpent: number;
  executedAt: number;
  feeLamports: number;
}

/** Raw token delta for one owner and mint, or null when the evidence is ambiguous. */
function tokenDelta(tx: VersionedTransactionResponse, owner: string, mint: string, decimals: number): bigint | null {
  const sum = (balances: TokenBalance[]): bigint | null => {
    let total = 0n;
    for (const balance of balances) {
      if (balance.mint !== mint) continue;
      // Missing ownership is ambiguous: it must not be interpreted as zero.
      if (!balance.owner) return null;
      if (balance.owner !== owner) continue;
      if (balance.uiTokenAmount.decimals !== decimals || !/^\d+$/.test(balance.uiTokenAmount.amount)) return null;
      total += BigInt(balance.uiTokenAmount.amount);
    }
    return total;
  };
  const before = sum(tx.meta!.preTokenBalances!);
  const after = sum(tx.meta!.postTokenBalances!);
  return before === null || after === null ? null : after - before;
}

/**
 * SOL received by the wallet, whether it arrived native or wrapped (BUG-045).
 *
 * Counts lamports across the wallet and every token account it owns, so rent paid
 * into a new account, rent returned by a closed one, and a wrap or unwrap all
 * cancel out. The network fee is added back because it is a cost, not a smaller fill.
 */
function solDelta(tx: VersionedTransactionResponse, owner: string): bigint | null {
  const { meta } = tx;
  const message = tx.transaction?.message as
    { staticAccountKeys?: PublicKey[]; accountKeys?: PublicKey[] } | undefined;
  const feePayer = (message?.staticAccountKeys ?? message?.accountKeys)?.[0];
  if (!meta || feePayer?.toBase58() !== owner) return null;
  const owned = new Set<number>([0]);
  for (const balance of [...meta.preTokenBalances!, ...meta.postTokenBalances!]) {
    if (!balance.owner) return null;
    if (balance.owner === owner) owned.add(balance.accountIndex);
  }
  let total = BigInt(meta.fee);
  for (const index of owned) {
    const before = meta.preBalances?.[index];
    const after = meta.postBalances?.[index];
    if (!Number.isSafeInteger(before) || !Number.isSafeInteger(after)) return null;
    total += BigInt(after) - BigInt(before);
  }
  return total;
}

/**
 * What a confirmed buy really filled, read from that transaction alone. Unlike a
 * wallet balance difference it cannot be skewed by another bot or a transfer.
 * Returns null when the chain evidence is missing or inconsistent.
 */
export async function confirmedBuyFill(
  connection: Connection,
  signature: string,
  wallet: PublicKey,
  usdcMint: string,
  mint: string,
  decimals: number,
  commitment: 'confirmed' | 'finalized' = 'confirmed'
): Promise<ConfirmedBuyFill | null> {
  const tx = await connection.getTransaction(signature, { commitment, maxSupportedTransactionVersion: 0 });
  if (!tx?.meta || tx.meta.err || !tx.meta.preTokenBalances || !tx.meta.postTokenBalances) return null;
  const owner = wallet.toBase58();
  const received = mint === WSOL_MINT ? solDelta(tx, owner) : tokenDelta(tx, owner, mint, decimals);
  const usdc = tokenDelta(tx, owner, usdcMint, 6);
  if (received === null || usdc === null || received <= 0n || usdc >= 0n) return null;
  const spent = -usdc;
  const max = BigInt(Number.MAX_SAFE_INTEGER);
  if (received > max || spent > max) return null;
  return {
    quantity: Number(received) / Math.pow(10, decimals),
    usdcSpent: Number(spent) / 1_000_000,
    executedAt: tx.blockTime === null || tx.blockTime === undefined ? Date.now() : tx.blockTime * 1000,
    feeLamports: tx.meta.fee,
  };
}
