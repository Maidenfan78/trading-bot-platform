import { Keypair } from '@solana/web3.js';
import type { Connection } from '@solana/web3.js';
import { confirmedBuyFill } from '../src/execution/transactionFill';
import { WSOL_MINT } from '../src/solana/mints';

const wallet = Keypair.generate().publicKey;
const me = wallet.toBase58();
const RENT = 2_039_280;
const FEE = 105_000;

const token = (accountIndex: number, mint: string, amount: string, decimals: number, owner: string | undefined = me) =>
  ({ accountIndex, mint, owner, uiTokenAmount: { amount, decimals } });

interface Tx { pre: unknown[]; post: unknown[]; preSol: number[]; postSol: number[]; err?: unknown; payer?: unknown }
function run(tx: Tx, mint = WSOL_MINT, decimals = 9) {
  const connection = { getTransaction: jest.fn().mockResolvedValue({
    blockTime: 1700000000,
    transaction: { message: { staticAccountKeys: [tx.payer ?? wallet] } },
    meta: { err: tx.err ?? null, fee: FEE, preBalances: tx.preSol, postBalances: tx.postSol,
      preTokenBalances: tx.pre, postTokenBalances: tx.post },
  }) } as unknown as Connection;
  return confirmedBuyFill(connection, 'sig', wallet, 'usdc', mint, decimals);
}
const usdcPre = token(1, 'usdc', '500000000', 6);
const usdcPost = token(1, 'usdc', '300000000', 6);

describe('confirmed buy fill', () => {
  it('measures an SPL token and ignores other owners', async () => {
    const fill = await run({ pre: [usdcPre, token(2, 'jup', '5', 6), token(3, 'jup', '900000000', 6, 'pool')],
      post: [usdcPost, token(2, 'jup', '900000005', 6), token(3, 'jup', '0', 6, 'pool')],
      preSol: [1e9, RENT, RENT, RENT], postSol: [1e9 - FEE, RENT, RENT, RENT] }, 'jup', 6);
    expect(fill).toEqual({ quantity: 900, usdcSpent: 200, executedAt: 1700000000000, feeLamports: FEE });
  });

  it('measures SOL paid out native, with the network fee excluded from the fill', async () => {
    const fill = await run({ pre: [usdcPre], post: [usdcPost],
      preSol: [50_000_000, RENT], postSol: [50_000_000 - FEE + 2_000_000_000, RENT] });
    expect(fill).toMatchObject({ quantity: 2, usdcSpent: 200, feeLamports: FEE });
  });

  it('measures SOL left wrapped in a new token account without counting its rent', async () => {
    const fill = await run({ pre: [usdcPre], post: [usdcPost, token(2, WSOL_MINT, '2000000000', 9)],
      preSol: [50_000_000, RENT, 0], postSol: [50_000_000 - FEE - RENT, RENT, RENT + 2_000_000_000] });
    expect(fill).toMatchObject({ quantity: 2 });
  });

  it('is not inflated when an existing wrapped balance is unwrapped by the same swap', async () => {
    const fill = await run({ pre: [usdcPre, token(2, WSOL_MINT, '3000000000', 9)], post: [usdcPost],
      preSol: [50_000_000, RENT, RENT + 3_000_000_000],
      postSol: [50_000_000 - FEE + RENT + 5_000_000_000, RENT, 0] });
    expect(fill).toMatchObject({ quantity: 2 });
  });

  it.each<[string, Partial<Tx>]>([
    ['failed transaction', { err: { failed: true } }],
    ['someone else paid the fee', { payer: Keypair.generate().publicKey }],
    ['no USDC spent', { post: [usdcPre] }],
    ['no SOL received', { postSol: [50_000_000 - FEE, RENT] }],
    ['unknown token account owner', { post: [usdcPost, { ...token(2, 'x', '1', 6), owner: undefined }] }],
  ])('returns null rather than guessing: %s', async (_name, change) => {
    expect(await run({ pre: [usdcPre], post: [usdcPost], preSol: [50_000_000, RENT],
      postSol: [2_050_000_000 - FEE, RENT], ...change })).toBeNull();
  });
});
