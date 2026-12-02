import { useEffect, useState } from 'react';
import { api, money, type Balance, type Trip } from '../api';

export function BalancesTab({ trip, version }: { trip: Trip; version: number }) {
  const [balances, setBalances] = useState<Balance[] | null>(null);
  const [error, setError] = useState('');

  useEffect(() => {
    api
      .get<{ balances: Balance[] }>(`/api/trips/${trip.id}/balances`)
      .then((r) => setBalances(r.balances))
      .catch((e) => setError(e.message));
  }, [trip.id, version]);

  if (error) return <div className="error">{error}</div>;
  if (!balances) return <p className="muted">Loading…</p>;

  const anySettled = balances.some((b) => Number(b.settled) !== 0);
  return (
    <>
      <p className="muted small">
        Net = paid − share{anySettled ? ' ± payments already settled' : ''}. Positive means others owe them; negative
        means they owe others.
      </p>
      <div className="card table-wrap">
        <table className="balances">
          <thead>
            <tr>
              <th>Member</th>
              <th className="num">Paid</th>
              <th className="num">Share</th>
              {anySettled && <th className="num">Settled</th>}
              <th className="num">Net</th>
            </tr>
          </thead>
          <tbody>
            {balances.map((b) => {
              const net = Number(b.net);
              return (
                <tr key={b.userId}>
                  <td>{b.name}</td>
                  <td className="num">{money(b.paid, trip.currency)}</td>
                  <td className="num">{money(b.share, trip.currency)}</td>
                  {anySettled && <td className="num">{money(b.settled, trip.currency)}</td>}
                  <td className={`num strong ${net > 0 ? 'pos' : net < 0 ? 'neg' : ''}`}>
                    {net > 0 ? '+' : ''}
                    {money(b.net, trip.currency)}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </>
  );
}
