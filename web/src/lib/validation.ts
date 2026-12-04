import { isAddress, parseEther } from 'viem';
import type { Address } from '../services/wallet';

const AMOUNT_RE = /^\d{1,30}(\.\d{1,18})?$/;
const ZERO_ADDRESS_RE = /^0x0{40}$/i;
export const MAX_DEADLINE_MINUTES = 1440;

/** Parses a positive decimal ETH amount (max 18 decimals) into wei; null when invalid or zero. */
export function parseEthAmount(text: string): bigint | null {
  const s = text.trim();
  if (!AMOUNT_RE.test(s)) return null;
  const wei = parseEther(s);
  return wei > 0n ? wei : null;
}

export interface WithdrawDraft {
  recipient: string;
  amount: string;
  deadlineMinutes: string;
}

export type WithdrawInput = { recipient: Address; amount: bigint; deadlineMinutes: number };

export function validateWithdrawDraft(d: WithdrawDraft): { ok: true; value: WithdrawInput } | { ok: false; error: string } {
  const recipient = d.recipient.trim();
  if (!isAddress(recipient, { strict: false }) || ZERO_ADDRESS_RE.test(recipient)) {
    return { ok: false, error: 'Recipient must be a valid, non-zero 0x address.' };
  }
  const amount = parseEthAmount(d.amount);
  if (amount === null) return { ok: false, error: 'Amount must be greater than 0 (max 18 decimals).' };
  const minutes = Number(d.deadlineMinutes);
  if (!Number.isInteger(minutes) || minutes < 1 || minutes > MAX_DEADLINE_MINUTES) {
    return { ok: false, error: `Deadline must be 1–${MAX_DEADLINE_MINUTES} minutes.` };
  }
  return { ok: true, value: { recipient: recipient.toLowerCase() as Address, amount, deadlineMinutes: minutes } };
}
