import type { WithdrawState } from '../hooks/useWithdraw';
import { formatEth, shortHex } from '../lib/format';
import { confirmations, isFinished } from '../lib/tx';
import { WITHDRAW_GAS_ESTIMATE } from '../services/abi';
import type { WithdrawAuth } from '../services/wallet';
import { useSession } from '../session/SessionContext';
import { TxStatus } from './TxStatus';

interface Props {
  state: WithdrawState & { auth: WithdrawAuth };
  onSign(): void;
  onSubmit(): void;
  onReset(): void;
}

function feeText(gasPrice: bigint, gasEstimate?: bigint) {
  return gasEstimate
    ? `${formatEth(gasEstimate * gasPrice)} (simulated ${gasEstimate} gas)`
    : `≤ ${formatEth(WITHDRAW_GAS_ESTIMATE * gasPrice)} (≤${WITHDRAW_GAS_ESTIMATE} gas)`;
}

export function WithdrawReview({ state, onSign, onSubmit, onReset }: Props) {
  const { chainId, vault, indexed } = useSession();
  const { step, auth, tx, message } = state;
  return (
    <div className="review" data-testid="review">
      <h3>Review before signing</h3>
      <dl>
        <dt>Recipient</dt>
        <dd>
          <code>{auth.recipient}</code>
        </dd>
        <dt>Amount</dt>
        <dd>{formatEth(auth.amount)}</dd>
        <dt>Network</dt>
        <dd>
          chainId {chainId} · vault {shortHex(vault)}
        </dd>
        <dt>Authorization nonce</dt>
        <dd>{auth.nonce.toString()}</dd>
        <dt>Expires</dt>
        <dd>{new Date(Number(auth.deadline) * 1000).toLocaleString()}</dd>
        <dt>Estimated network fee</dt>
        <dd data-testid="fee">{feeText(state.gasPrice ?? 0n, state.gasEstimate)}</dd>
      </dl>

      {step === 'review' && (
        <div className="row">
          <button onClick={onSign}>Sign withdrawal</button>
          <button onClick={onReset}>Edit</button>
        </div>
      )}
      {step === 'signing' && <p>Waiting for signature in your wallet…</p>}
      {step === 'signed' && (
        <div className="row">
          <button onClick={onSubmit}>Submit transaction</button>
          <button onClick={onReset}>Discard signature</button>
        </div>
      )}

      <TxStatus tx={tx} confirmations={confirmations(tx.receipt, indexed?.chainHead)} />
      {message && (
        <p className="err" role="alert">
          {message}
        </p>
      )}
      {isFinished(tx) && <button onClick={onReset}>New withdrawal</button>}
    </div>
  );
}
