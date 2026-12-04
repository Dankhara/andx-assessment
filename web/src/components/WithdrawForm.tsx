import type { ChangeEvent } from 'react';
import type { WithdrawDraft } from '../lib/validation';

interface Props {
  draft: WithdrawDraft;
  error?: string;
  onChange(draft: WithdrawDraft): void;
  onReview(): void;
}

export function WithdrawForm({ draft, error, onChange, onReview }: Props) {
  const field = (key: keyof WithdrawDraft) => ({
    value: draft[key],
    onChange: (e: ChangeEvent<HTMLInputElement>) => onChange({ ...draft, [key]: e.target.value }),
  });
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        onReview();
      }}
    >
      <label>
        Recipient <input aria-label="recipient" {...field('recipient')} />
      </label>
      <label>
        Amount (ETH) <input aria-label="withdraw amount" {...field('amount')} />
      </label>
      <label>
        Valid for (minutes) <input aria-label="deadline minutes" {...field('deadlineMinutes')} />
      </label>
      <button type="submit">Review</button>
      {error && (
        <p className="err" role="alert">
          {error}
        </p>
      )}
    </form>
  );
}
