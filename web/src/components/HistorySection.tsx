import { formatEth, shortHex } from '../lib/format';
import type { HistoryItem } from '../services/api';

export function HistorySection({ items, hasMore, onLoadMore }: { items: HistoryItem[]; hasMore: boolean; onLoadMore(): void }) {
  return (
    <section aria-label="history">
      <h2>History</h2>
      {items.length === 0 ? (
        <p className="muted">No activity.</p>
      ) : (
        <table>
          <thead>
            <tr>
              <th>Block</th>
              <th>Kind</th>
              <th>Amount</th>
              <th>Recipient</th>
              <th>Tx</th>
            </tr>
          </thead>
          <tbody>
            {items.map((h) => (
              <tr key={h.id}>
                <td>{h.blockNumber}</td>
                <td>{h.kind}</td>
                <td>{formatEth(h.amountWei)}</td>
                <td>{h.recipient ? <code>{shortHex(h.recipient)}</code> : '—'}</td>
                <td>
                  <code>{shortHex(h.transactionHash)}</code>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {hasMore && <button onClick={onLoadMore}>Load more</button>}
    </section>
  );
}
