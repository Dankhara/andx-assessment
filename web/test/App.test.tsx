import { describe, it, expect, afterEach, vi } from 'vitest';
import { render, screen, fireEvent, waitFor, cleanup, act } from '@testing-library/react';
import { encodeAbiParameters, parseEther, type Hex } from 'viem';
import { App } from '../src/App';
import type { Api, Account, HistoryPage } from '../src/services/api';
import type { Eip1193Provider } from '../src/services/eip1193';

const VAULT = '0x5fbdb2315678afecb367f032d93f642f64180aa3';
const ALICE = '0x70997970c51812dc3a010c7d01b50e0d17dc79c8';
const BOB = '0x3c44cdddb6a900fa2b585dd299e03d12fa4293bc';
const CAROL = '0x90f79bf6eb2c4f870365e785982e1f101e93b906';
const TX = ('0x' + 'ab'.repeat(32)) as Hex;

afterEach(() => cleanup());

/** Scriptable EIP-1193 wallet. */
class MockWallet implements Eip1193Provider {
  chainId = 31337;
  accounts = [ALICE];
  vaultBalance = parseEther('2');
  walletEth = parseEther('10000');
  nonce = 0n;
  signBehavior: 'ok' | 'reject' = 'ok';
  sendBehavior: 'ok' | 'reject' = 'ok';
  receiptStatus: '0x1' | '0x0' = '0x1';
  receiptAfterPolls = 0;
  polls = 0;
  sent: unknown[] = [];
  signed: unknown[] = [];
  calls: string[] = [];
  private l = new Map<string, Set<(...a: unknown[]) => void>>();

  on(ev: string, fn: (...a: unknown[]) => void) {
    if (!this.l.has(ev)) this.l.set(ev, new Set());
    this.l.get(ev)!.add(fn);
  }
  removeListener(ev: string, fn: (...a: unknown[]) => void) {
    this.l.get(ev)?.delete(fn);
  }
  emit(ev: string, ...a: unknown[]) {
    this.l.get(ev)?.forEach((f) => f(...a));
  }

  async request({ method, params = [] }: { method: string; params?: unknown[] }): Promise<unknown> {
    this.calls.push(method);
    switch (method) {
      case 'eth_requestAccounts':
      case 'eth_accounts':
        return this.accounts;
      case 'eth_chainId':
        return '0x' + this.chainId.toString(16);
      case 'wallet_switchEthereumChain':
        this.chainId = Number((params[0] as { chainId: string }).chainId);
        this.emit('chainChanged', '0x' + this.chainId.toString(16));
        return null;
      case 'eth_call': {
        const data = (params[0] as { data: string }).data;
        const isNonce = data.startsWith('0x7ecebe00'); // nonces(address)
        return encodeAbiParameters([{ type: 'uint256' }], [isNonce ? this.nonce : this.vaultBalance]);
      }
      case 'eth_getBlockByNumber':
        return { timestamp: '0x6553f100', number: '0x10' };
      case 'eth_getBalance':
        return '0x' + this.walletEth.toString(16);
      case 'eth_gasPrice':
        return '0x3b9aca00'; // 1 gwei
      case 'eth_estimateGas':
        return '0x12e21'; // 77345
      case 'eth_blockNumber':
        return '0x10';
      case 'eth_signTypedData_v4':
        if (this.signBehavior === 'reject') throw Object.assign(new Error('User rejected the request.'), { code: 4001 });
        this.signed.push(params);
        return '0x' + '11'.repeat(65);
      case 'eth_sendTransaction':
        if (this.sendBehavior === 'reject') throw Object.assign(new Error('User denied transaction signature.'), { code: 4001 });
        this.sent.push(params[0]);
        return TX;
      case 'eth_getTransactionReceipt':
        if (this.polls++ < this.receiptAfterPolls) return null;
        return { status: this.receiptStatus, blockNumber: '0x11', blockHash: '0x' + 'cd'.repeat(32), transactionHash: TX, gasUsed: '0x12e21' };
      default:
        throw new Error(`unmocked ${method}`);
    }
  }
}

function mockApi(over: Partial<{ stale: boolean; indexedBlock: number; history: HistoryPage['items'] }> = {}) {
  const state = { stale: over.stale ?? false, indexedBlock: over.indexedBlock ?? 16, history: over.history ?? [] };
  const api = {
    state,
    config: vi.fn(async () => ({ chainId: 31337, contract: VAULT as `0x${string}`, deployBlock: 1 })),
    account: vi.fn(async (a: string): Promise<Account> => ({
      address: a,
      balanceWei: parseEther('2').toString(),
      nonce: '0',
      indexedBlock: state.indexedBlock,
      indexedHash: '0x' + '00'.repeat(32),
      chainHead: 20,
      stale: state.stale,
    })),
    history: vi.fn(async (): Promise<HistoryPage> => ({ items: state.history, nextCursor: null, indexedBlock: state.indexedBlock, indexedHash: '0x' })),
  };
  return api;
}

async function setup(wallet = new MockWallet(), api = mockApi()) {
  render(<App api={api as unknown as Api} providers={{ injected: wallet }} pollMs={50} reconcileTimeoutMs={3000} />);
  fireEvent.click(screen.getByText('Connect browser wallet'));
  return { wallet, api };
}

async function toReview(recipient = CAROL, amount = '0.5') {
  fireEvent.change(await screen.findByLabelText('recipient'), { target: { value: recipient } });
  fireEvent.change(screen.getByLabelText('withdraw amount'), { target: { value: amount } });
  fireEvent.click(screen.getByText('Review'));
}

describe('web flow', () => {
  it('shows chain/account/balance and reviews recipient, amount, chain and fee BEFORE signing', async () => {
    const { wallet } = await setup();
    expect(await screen.findByTestId('account')).toHaveProperty('textContent', ALICE);
    expect(screen.getByTestId('chain').textContent).toBe('31337');
    expect((await screen.findByTestId('balance')).textContent).toBe('2 ETH');
    expect((await screen.findByTestId('wallet-balance')).textContent).toBe('10000 ETH');
    await toReview();
    const review = await screen.findByTestId('review');
    expect(review.textContent).toContain(CAROL);
    expect(review.textContent).toContain('0.5 ETH');
    expect(review.textContent).toContain('chainId 31337');
    expect(screen.getByTestId('fee').textContent).toMatch(/ETH/);
    expect(wallet.signed).toHaveLength(0); // nothing signed yet
  });

  it('wrong chain: blocks actions and offers a switch; recovers after switching', async () => {
    const wallet = new MockWallet();
    wallet.chainId = 1;
    await setup(wallet);
    expect((await screen.findByRole('alert')).textContent).toMatch(/Wrong network \(1\)/);
    expect(screen.queryByLabelText('deposit')).toBeNull();
    fireEvent.click(screen.getByText('Switch network'));
    expect(await screen.findByLabelText('deposit')).toBeTruthy();
    expect(wallet.calls).toContain('wallet_switchEthereumChain');
  });

  it('wallet account change invalidates a signed-but-unsubmitted withdrawal', async () => {
    const { wallet } = await setup();
    await toReview();
    fireEvent.click(await screen.findByText('Sign withdrawal'));
    expect(await screen.findByText('Submit transaction')).toBeTruthy();
    act(() => wallet.emit('accountsChanged', [BOB]));
    await waitFor(() => expect(screen.queryByText('Submit transaction')).toBeNull());
    expect(screen.getByRole('status').textContent).toMatch(/account changed/i);
    expect(screen.getByTestId('account').textContent).toBe(BOB);
    expect(wallet.sent).toHaveLength(0);
  });

  it('chain change mid-flow also clears pending state', async () => {
    const { wallet } = await setup();
    await toReview();
    await screen.findByText('Sign withdrawal');
    act(() => wallet.emit('chainChanged', '0x1'));
    await waitFor(() => expect(screen.queryByTestId('review')).toBeNull());
    expect(screen.getAllByRole('alert').some((x) => /Wrong network/.test(x.textContent ?? ''))).toBe(true);
  });

  it('rejected signature: clear message, nothing submitted, user can retry', async () => {
    const wallet = new MockWallet();
    wallet.signBehavior = 'reject';
    await setup(wallet);
    await toReview();
    fireEvent.click(await screen.findByText('Sign withdrawal'));
    expect((await screen.findByRole('alert')).textContent).toMatch(/Signature rejected/);
    expect(screen.getByText('Sign withdrawal')).toBeTruthy();
    expect(wallet.sent).toHaveLength(0);
  });

  it('insufficient vault balance is caught before signing', async () => {
    const { wallet } = await setup();
    await toReview(CAROL, '5');
    expect((await screen.findByRole('alert')).textContent).toMatch(/Insufficient vault balance/);
    expect(screen.queryByTestId('review')).toBeNull();
    expect(wallet.signed).toHaveLength(0);
  });

  it('pending transaction is shown as pending (hash is not success), then reconciled only after indexing', async () => {
    const wallet = new MockWallet();
    wallet.receiptAfterPolls = 2;
    const api = mockApi({ indexedBlock: 16 });
    await setup(wallet, api);
    await toReview();
    fireEvent.click(await screen.findByText('Sign withdrawal'));
    fireEvent.click(await screen.findByText('Submit transaction'));
    await waitFor(() => expect(screen.getByTestId('tx-status').dataset.phase).toBe('pending'));
    expect(screen.getByTestId('tx-status').textContent).toMatch(/not yet mined/);
    await waitFor(() => expect(screen.getByTestId('tx-status').dataset.phase).toBe('reconciling'), { timeout: 3000 });
    // indexer catches up to block 17 and the tx appears in history
    api.state.indexedBlock = 17;
    api.state.history = [{ id: 'x', kind: 'withdrawal', owner: ALICE, recipient: CAROL, amountWei: '500000000000000000', nonce: '0', blockNumber: 17, blockHash: '0x', transactionHash: TX, transactionIndex: 0, logIndex: 0 }];
    await waitFor(() => expect(screen.getByTestId('tx-status').dataset.phase).toBe('done'), { timeout: 3000 });
    expect(screen.getByTestId('tx-status').textContent).toMatch(/confirmations/);
    expect(screen.getByTestId('tx-status').textContent).toMatch(/≥4 confirmations/);
  });

  it('reverted receipt is reported as failure, never success', async () => {
    const wallet = new MockWallet();
    wallet.receiptStatus = '0x0';
    await setup(wallet);
    await toReview();
    fireEvent.click(await screen.findByText('Sign withdrawal'));
    fireEvent.click(await screen.findByText('Submit transaction'));
    await waitFor(() => expect(screen.getByTestId('tx-status').dataset.phase).toBe('failed'));
    expect(screen.getByTestId('tx-status').textContent).toMatch(/reverted on-chain/);
    expect(screen.queryByText(/and indexed/)).toBeNull();
  });

  it('deposit with reverted receipt is a failure; rejected deposit is reported', async () => {
    const wallet = new MockWallet();
    wallet.receiptStatus = '0x0';
    await setup(wallet);
    fireEvent.click(await screen.findByRole('button', { name: 'Deposit' }));
    await waitFor(() => expect(screen.getByTestId('tx-status').dataset.phase).toBe('failed'), { timeout: 3000 });
    wallet.sendBehavior = 'reject';
    fireEvent.click(screen.getByRole('button', { name: 'Deposit' }));
    expect(await screen.findByText(/rejected in the wallet/)).toBeTruthy();
  });

  it('stale indexer status is shown', async () => {
    await setup(new MockWallet(), mockApi({ stale: true }));
    expect((await screen.findByTestId('stale')).textContent).toMatch(/stale/);
  });

  it('input and error text are rendered as text, never as HTML', async () => {
    const wallet = new MockWallet();
    const payload = '<img src=x onerror="window.__xss=1">';
    const base = MockWallet.prototype.request.bind(wallet);
    wallet.request = async (a) => {
      if (a.method === 'eth_sendTransaction') throw new Error(payload);
      return base(a);
    };
    await setup(wallet);
    fireEvent.click(await screen.findByRole('button', { name: 'Deposit' }));
    expect(await screen.findByText(payload)).toBeTruthy(); // shown literally
    await toReview(payload, '1');
    expect((await screen.findAllByRole('alert')).some((x) => /valid, non-zero/.test(x.textContent ?? ''))).toBe(true);
    expect(document.querySelector('img')).toBeNull();
    expect((window as unknown as { __xss?: number }).__xss).toBeUndefined();
  });
});
