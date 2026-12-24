import { PublicKey } from '@solana/web3.js';
import { JupiterClient } from '../src/solana/jupiter';
import { toRawAmount } from '../src/solana/amounts';

const mockQuoteGet = jest.fn();
jest.mock('@jup-ag/api', () => ({ createJupiterApiClient: () => ({ quoteGet: mockQuoteGet }) }));

const MINT = PublicKey.default.toBase58();
const client = () => new JupiterClient({ rpcUrl: 'http://localhost:1', usdcMint: 'USDC', wbtcMint: 'WBTC',
  slippageBps: 50, maxPriceImpactBps: 100 });
const respond = (priceImpactPct: unknown, outAmount = '1000000') =>
  mockQuoteGet.mockResolvedValue({ inAmount: '1000000', outAmount, priceImpactPct });

beforeEach(() => mockQuoteGet.mockReset());

describe('toRawAmount', () => {
  it('converts exactly where plain multiplication falls just short', () => {
    expect(Math.floor(0.29 * 100)).toBe(28);
    expect(toRawAmount(0.29, 2)).toBe(29);
    expect(toRawAmount(1.005, 3)).toBe(1005);
    expect(toRawAmount(200, 6)).toBe(200_000_000);
  });

  it('returns every quantity the chain reported, whatever its decimals', () => {
    for (const decimals of [6, 8, 9]) {
      for (let raw = 1; raw < 1e13; raw = raw * 3 + 7) {
        expect(toRawAmount(raw / 10 ** decimals, decimals)).toBe(raw);
      }
    }
  });

  it('rounds a genuine fraction of a unit down, never up', () => {
    expect(toRawAmount(1.0000019, 6)).toBe(1_000_001);
  });

  it.each([0, -1, NaN, Infinity, 1e-7, 1e12])('refuses %p, which is not a usable amount', amount => {
    expect(() => toRawAmount(amount, 6)).toThrow('not a usable quantity');
  });
});

describe('quote acceptance (BUG-059)', () => {
  // Real figures: 100 USDC, 100k USDC and 2M USDC into JUP, 2026-12-25.
  it.each([['0.00047', true], ['0.0099', true], ['0.01109', false], ['0.5365', false], ['-0.0001', true]])(
    'reads an impact of %s as a fraction against a 1%% limit', async (impact, accepted) => {
      respond(impact);
      expect(await client().getQuoteUsdcToToken(100, MINT, 6) !== null).toBe(accepted);
      expect(await client().getQuoteTokenToUsdc(100, MINT, 6) !== null).toBe(accepted);
    });

  it.each([undefined, '', 'n/a'])('refuses a quote whose impact is unknown: %p', async impact => {
    respond(impact);
    expect(await client().getQuoteUsdcToToken(100, MINT, 6)).toBeNull();
  });

  it('refuses a quote that returns nothing, and never asks for an order of nothing', async () => {
    respond('0', '0');
    expect(await client().getQuoteUsdcToToken(100, MINT, 6)).toBeNull();
    mockQuoteGet.mockClear();
    for (const amount of [0, 1e-9, NaN]) {
      expect(await client().getQuoteUsdcToToken(amount, MINT, 6)).toBeNull();
      expect(await client().getQuoteTokenToUsdc(amount, MINT, 6)).toBeNull();
      expect(await client().getQuoteUsdcToBtc(amount)).toBeNull();
      expect(await client().getQuoteBtcToUsdc(amount, MINT)).toBeNull();
    }
    expect(mockQuoteGet).not.toHaveBeenCalled();
  });
});

describe('validateQuote', () => {
  const original = (outAmount: string) => ({ inputMint: 'USDC', outputMint: MINT, inAmount: '1000000',
    outAmount, priceImpactPct: 0, route: {} }) as any;

  it.each([['0', '1000'], ['1000', '0'], ['x', '1000']])('fails when a quote returns nothing (%s, %s)', async (was, now) => {
    respond('0', now);
    expect(await client().validateQuote(original(was))).toBe(false);
  });

  it('still accepts a small change and refuses a large one', async () => {
    respond('0', '995');
    expect(await client().validateQuote(original('1000'), 1)).toBe(true);
    respond('0', '980');
    expect(await client().validateQuote(original('1000'), 1)).toBe(false);
  });
});
