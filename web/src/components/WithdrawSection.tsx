import { useState } from 'react';
import { useWithdraw } from '../hooks/useWithdraw';
import type { WithdrawDraft } from '../lib/validation';
import { WithdrawForm } from './WithdrawForm';
import { WithdrawReview } from './WithdrawReview';

const EMPTY_DRAFT: WithdrawDraft = { recipient: '', amount: '', deadlineMinutes: '10' };

export function WithdrawSection() {
  const { state, review, sign, submit, reset } = useWithdraw();
  const [draft, setDraft] = useState(EMPTY_DRAFT);
  const { auth } = state;
  return (
    <section aria-label="withdraw">
      <h2>Withdraw (signed authorization)</h2>
      {state.step === 'form' || !auth ? (
        <WithdrawForm draft={draft} error={state.message} onChange={setDraft} onReview={() => void review(draft)} />
      ) : (
        <WithdrawReview state={{ ...state, auth }} onSign={() => void sign()} onSubmit={() => void submit()} onReset={reset} />
      )}
    </section>
  );
}
