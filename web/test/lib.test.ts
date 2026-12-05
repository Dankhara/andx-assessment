import { describe, it, expect } from 'vitest';
import { withdrawDeadline } from '../src/lib/deadline';
import { revertReason } from '../src/services/wallet';
import { parseEther } from 'viem';
import { confirmations, isBusy, isFinished } from '../src/lib/tx';
import { parseEthAmount, validateWithdrawDraft } from '../src/lib/validation';

const CAROL = '0x90F79bf6EB2c4f870365E785982E1f101E93b906';

describe('parseEthAmount', () => {
  it.each(['0', '0.0', '', 'abc', '-1', '1e3', '1.1234567890123456789', ' ', '0x10'])('rejects %j', (s) => {
    expect(parseEthAmount(s)).toBeNull();
  });
  it('parses exact wei, including the smallest unit', () => {
    expect(parseEthAmount(' 1.5 ')).toBe(parseEther('1.5'));
    expect(parseEthAmount('0.000000000000000001')).toBe(1n);
  });
});

describe('validateWithdrawDraft', () => {
  const ok = { recipient: CAROL, amount: '0.5', deadlineMinutes: '10' };
  it('normalizes a valid draft', () => {
    expect(validateWithdrawDraft(ok)).toEqual({ ok: true, value: { recipient: CAROL.toLowerCase(), amount: parseEther('0.5'), deadlineMinutes: 10 } });
  });
  it.each([
    [{ recipient: '0x' + '0'.repeat(40) }, /non-zero/],
    [{ recipient: 'carol' }, /valid/],
    [{ amount: '0' }, /greater than 0/],
    [{ deadlineMinutes: '0' }, /1–1440/],
    [{ deadlineMinutes: '1441' }, /1–1440/],
    [{ deadlineMinutes: '2.5' }, /1–1440/],
  ])('rejects %j', (patch, error) => {
    const r = validateWithdrawDraft({ ...ok, ...patch });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toMatch(error);
  });
});

describe('tx state helpers', () => {
  const receipt = { status: 'success' as const, blockNumber: 10, blockHash: '0x', transactionHash: '0x', gasUsed: 1n };
  it('counts confirmations from the indexed chain head', () => {
    expect(confirmations(receipt, 10)).toBe(1);
    expect(confirmations(receipt, 13)).toBe(4);
    expect(confirmations(receipt, undefined)).toBe(0);
    expect(confirmations(undefined, 13)).toBe(0);
  });
  it('classifies phases', () => {
    expect(isBusy({ phase: 'pending' })).toBe(true);
    expect(isBusy({ phase: 'done' })).toBe(false);
    expect(isFinished({ phase: 'failed' })).toBe(true);
    expect(isFinished({ phase: 'reconciling' })).toBe(false);
  });
});

describe('withdrawDeadline', () => {
  it('uses the local clock when the latest block is old (idle anvil)', () => {
    const staleBlock = 1_000n;
    expect(withdrawDeadline(staleBlock, 5_000_000, 10)).toBe(5_000n + 600n);
  });
  it('uses the block time when the chain is ahead of the local clock', () => {
    expect(withdrawDeadline(9_000n, 5_000_000, 1)).toBe(9_060n);
  });
});

describe('revertReason', () => {
  it('decodes a custom error that only appears in the message text', () => {
    const e = new Error(
      'execution reverted: custom error 0xaa2fd925: 000000000000000000000000000000000000000000000000000000006b1392df000000000000000000000000000000000000000000000000000000006b1399f8',
    );
    expect(revertReason(e)).toBe('Expired(1796444895, 1796446712)');
  });
  it('falls back to the first message line', () => {
    expect(revertReason(new Error('boom\nstack'))).toBe('boom');
  });
});
