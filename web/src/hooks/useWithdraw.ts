import { useState } from 'react';
import type { Hex } from 'viem';
import { isAbortError } from '../lib/abort';
import { withdrawDeadline } from '../lib/deadline';
import { errorMessage, formatEth } from '../lib/format';
import { IDLE_TX, type TxState } from '../lib/tx';
import { validateWithdrawDraft, type WithdrawDraft } from '../lib/validation';
import { isUserRejection } from '../services/eip1193';
import { revertReason, type WithdrawAuth } from '../services/wallet';
import { useSession } from '../session/SessionContext';
import { useTransactionTracker } from './useTransactionTracker';
import { useUnmountSignal } from './useUnmountSignal';

/** form -> review -> signing -> signed -> submitted. Any step can go back to the form. */
export type WithdrawStep = 'form' | 'review' | 'signing' | 'signed' | 'submitted';

export interface WithdrawState {
  step: WithdrawStep;
  auth?: WithdrawAuth;
  sig?: Hex;
  gasPrice?: bigint;
  /** Gas from simulating the signed call; set once signed. */
  gasEstimate?: bigint;
  /** Error to show on the current step (form validation, rejected signature, ...). */
  message?: string;
  tx: TxState;
}

const INITIAL: WithdrawState = { step: 'form', tx: IDLE_TX };
const GAS_HEADROOM_PERCENT = 120n;

export function useWithdraw() {
  const { wallet, owner, vault, chainId } = useSession();
  const track = useTransactionTracker();
  const signal = useUnmountSignal();
  const [state, setState] = useState<WithdrawState>(INITIAL);
  const patch = (p: Partial<WithdrawState>) => setState((s) => ({ ...s, ...p }));

  /** Validates the draft and builds the authorization from on-chain data (never the possibly stale API). */
  async function review(draft: WithdrawDraft) {
    const v = validateWithdrawDraft(draft);
    if (!v.ok) return patch({ message: v.error });
    const s = signal();
    patch({ message: undefined });
    try {
      const [balance, nonce, now, gasPrice] = await Promise.all([
        wallet.onchainBalance(vault, owner),
        wallet.onchainNonce(vault, owner),
        wallet.blockTimestamp(),
        wallet.gasPrice(),
      ]);
      if (s.aborted) return;
      const { recipient, amount, deadlineMinutes } = v.value;
      if (amount > balance) return patch({ message: `Insufficient vault balance: you have ${formatEth(balance)}.` });
      setState({
        step: 'review',
        auth: { owner, recipient, amount, nonce, deadline: withdrawDeadline(now, Date.now(), deadlineMinutes) },
        gasPrice,
        tx: IDLE_TX,
      });
    } catch (e) {
      if (!s.aborted) patch({ message: `Could not prepare withdrawal: ${errorMessage(e)}` });
    }
  }

  async function sign() {
    const auth = state.auth;
    if (!auth) return;
    const s = signal();
    patch({ step: 'signing', message: undefined });
    let sig: Hex;
    try {
      sig = await wallet.signWithdraw(chainId, vault, auth);
    } catch (e) {
      if (s.aborted) return;
      const message = isUserRejection(e) ? 'Signature rejected in the wallet. Nothing was signed.' : `Signing failed: ${errorMessage(e)}`;
      return patch({ step: 'review', message });
    }
    try {
      const gasEstimate = await wallet.estimateWithdrawGas(owner, vault, auth, sig);
      if (!s.aborted) patch({ step: 'signed', sig, gasEstimate });
    } catch (e) {
      // The simulation says it would revert: stop before the user pays gas for a failure.
      if (!s.aborted) patch({ step: 'submitted', tx: { phase: 'failed', message: `This withdrawal would fail: ${revertReason(e)}` } });
    }
  }

  async function submit() {
    const { auth, sig, gasEstimate } = state;
    if (!auth || !sig) return;
    const s = signal();
    patch({ step: 'submitted', message: undefined, tx: { phase: 'awaiting-wallet' } });
    try {
      const gas = gasEstimate ? (gasEstimate * GAS_HEADROOM_PERCENT) / 100n : undefined;
      const hash = await wallet.sendWithdraw(owner, vault, auth, sig, gas);
      s.throwIfAborted();
      await track(hash, s, (tx) => patch({ tx }), {
        reverted: 'Transaction reverted on-chain (e.g. nonce already used or deadline passed). Your balance is unchanged.',
        notIndexed: 'Mined, but not yet reflected by the indexer (see status above).',
      });
    } catch (e) {
      if (isAbortError(e) || s.aborted) return;
      const message = isUserRejection(e) ? 'Transaction rejected in the wallet. The signed authorization was not submitted.' : revertReason(e);
      patch({ step: 'signed', message, tx: IDLE_TX });
    }
  }

  const reset = () => setState(INITIAL);

  return { state, review, sign, submit, reset };
}
