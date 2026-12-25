import { PublicKey } from '@solana/web3.js';
import { getTokenBalance, canClosePosition, canTradeAsset } from '../src/solana/balances';

jest.mock('@solana/spl-token', () => {
  return {
    getAccount: jest.fn(),
    getAssociatedTokenAddress: jest.fn(),
    getMint: jest.fn(),
    TOKEN_PROGRAM_ID: 'TokenProgram',
  };
});

const splToken = jest.requireMock('@solana/spl-token') as {
  getAccount: jest.Mock;
  getAssociatedTokenAddress: jest.Mock;
  getMint: jest.Mock;
};

describe('getTokenBalance decimals', () => {
  it('caches mint decimals from chain', async () => {
    const connection = {} as any;
    const wallet = new PublicKey('11111111111111111111111111111111');
    const mint = new PublicKey('So11111111111111111111111111111111111111112');

    splToken.getAssociatedTokenAddress.mockResolvedValue(mint);
    splToken.getAccount.mockResolvedValue({ amount: BigInt(1000) });
    splToken.getMint.mockResolvedValue({ decimals: 3 });

    const first = await getTokenBalance(connection, wallet, mint);
    const second = await getTokenBalance(connection, wallet, mint);

    expect(first).toBe(1);
    expect(second).toBe(1);
    expect(splToken.getMint).toHaveBeenCalledTimes(1);
  });
});

describe('canClosePosition sell reserve (BUG-032)', () => {
  const WBTC = '3NZ9JMVBmGAqocybic2c7LQCJScmgsAZ6vQqTDzcqmJh';
  const JUP = 'JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN';
  const wallet = new PublicKey('11111111111111111111111111111111');
  const config = { minBtcBalance: 0.001, minUsdcReserve: 50 };

  /** Give the wallet exactly `balance` of the mint, whatever its decimals. */
  function walletHolding(balance: number) {
    splToken.getAssociatedTokenAddress.mockResolvedValue(
      new PublicKey('11111111111111111111111111111111')
    );
    splToken.getMint.mockResolvedValue({ decimals: 0 });
    splToken.getAccount.mockResolvedValue({ amount: BigInt(balance) });
  }

  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('keeps minBtcBalance back for BTC', async () => {
    walletHolding(1);
    // 1 BTC held, 1 BTC wanted, 0.001 reserved -> 0.999 available, so refuse.
    const res = await canClosePosition({} as any, wallet, WBTC, 1, config, undefined, 'WBTC');
    expect(res.canClose).toBe(false);
    expect(res.reason).toContain('Insufficient WBTC');
    expect(res.reason).toContain('keeping 0.001 WBTC minimum');
  });

  it('does not apply the BTC floor to a non-BTC asset', async () => {
    walletHolding(1);
    // The same shape in JUP must succeed: 0.001 is a BTC-denominated number and
    // withholding it from JUP is what BUG-032 was.
    const res = await canClosePosition({} as any, wallet, JUP, 1, config, undefined, 'JUP');
    expect(res.canClose).toBe(true);
  });

  it('honours an explicit per-asset floor over the BTC one', async () => {
    walletHolding(1);
    const res = await canClosePosition(
      {} as any,
      wallet,
      JUP,
      1,
      { ...config, minAssetBalance: { JUP: 0.5 } },
      undefined,
      'JUP'
    );
    expect(res.canClose).toBe(false);
    expect(res.reason).toContain('keeping 0.5 JUP minimum');
  });

  it('still refuses to sell more than the wallet holds, with no floor at all', async () => {
    walletHolding(1);
    // The hold leg's protection does not come from the floor - it comes from
    // never asking to sell more than the trade leg's quantity.
    const res = await canClosePosition({} as any, wallet, JUP, 2, config, undefined, 'JUP');
    expect(res.canClose).toBe(false);
    expect(res.reason).not.toContain('keeping');
  });

  it('falls back to the mint in the message when no symbol is passed', async () => {
    walletHolding(0);
    const res = await canClosePosition({} as any, wallet, JUP, 1, config);
    expect(res.canClose).toBe(false);
    expect(res.reason).toContain(`Insufficient ${JUP}`);
  });
});

describe('SOL is sold from the native balance (BUG-045)', () => {
  const SOL = 'So11111111111111111111111111111111111111112';
  const wallet = new PublicKey('11111111111111111111111111111111');
  const config = { minBtcBalance: 0.001, minUsdcReserve: 50, minNativeSolReserve: 0.05 };
  const missing = () => Object.assign(new Error(''), { name: 'TokenAccountNotFoundError' });

  function holding(native: number, wrapped: number) {
    splToken.getAssociatedTokenAddress.mockResolvedValue(wallet);
    if (wrapped > 0) splToken.getAccount.mockResolvedValue({ amount: BigInt(Math.round(wrapped * 1000)) });
    else splToken.getAccount.mockRejectedValue(missing());
    return { getBalance: jest.fn().mockResolvedValue(Math.round(native * 1e9)) } as any;
  }
  const close = (connection: any, quantity: number, extra = {}) =>
    canClosePosition(connection, wallet, SOL, quantity, { ...config, ...extra }, undefined, 'SOL');

  beforeEach(() => jest.clearAllMocks());

  it('sells native SOL when no wrapped account exists', async () => {
    expect(await close(holding(1.05, 0), 1)).toEqual({ canClose: true });
  });

  it('never dips into the fee reserve, which also has a safe default', async () => {
    const result = await close(holding(1.0499, 0), 1);
    expect(result.canClose).toBe(false);
    expect(result.reason).toContain('keeping 0.05 SOL minimum');
    expect((await close(holding(1.0499, 0), 1, { minNativeSolReserve: undefined })).canClose).toBe(false);
  });

  it('does not count wrapped SOL, and says why', async () => {
    for (const native of [0.05, 0.6]) {
      const result = await close(holding(native, 3), 1);
      expect(result.canClose).toBe(false);
      expect(result.reason).toContain('3.00000000 more is wrapped');
    }
    expect((await close(holding(1.05, 3), 1)).canClose).toBe(true);
  });
});

describe('an asset the wallet has never held (BUG-058)', () => {
  const wallet = new PublicKey('11111111111111111111111111111111');
  const usdc = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v';
  const jup = 'JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN';

  it('has a zero balance and can still be bought for the first time', async () => {
    splToken.getAssociatedTokenAddress.mockImplementation(async (mint: PublicKey) => mint);
    splToken.getMint.mockResolvedValue({ decimals: 6 });
    // The real library error: a name and an empty message.
    const real = new (jest.requireActual('@solana/spl-token').TokenAccountNotFoundError)();
    splToken.getAccount.mockImplementation(async (_c: unknown, account: PublicKey) => {
      if (account.toBase58() === usdc) return { amount: BigInt(1_000_000_000) };
      throw real;
    });
    expect(await canTradeAsset({} as any, wallet, usdc, jup, 100, { minBtcBalance: 0, minUsdcReserve: 50 }))
      .toEqual({ canTrade: true, usdc: 1000, asset: 0 });
  });

  it('refuses to guess decimals when the mint cannot be read', async () => {
    splToken.getAccount.mockResolvedValue({ amount: BigInt(5) });
    splToken.getMint.mockRejectedValue(new Error('RPC down'));
    await expect(getTokenBalance({} as any, wallet, new PublicKey('cbbtcf3aa214zXHbiAZQwf4122FBYbraNdFqgw4iMij')))
      .rejects.toThrow('Could not read decimals');
  });
});
