import { useEffect, useState } from 'react';
import { api, money, type SettlementResponse, type Transfer, type Trip } from '../api';

export function SettleTab({ trip, version, onChange }: { trip: Trip; version: number; onChange: () => void }) {
  const [data, setData] = useState<SettlementResponse | null>(null);
  const [error, setError] = useState('');
  // A failed "Mark as paid" shows here, so the list of transfers stays on screen.
  const [actionError, setActionError] = useState('');
  const [busyKey, setBusyKey] = useState('');

  useEffect(() => {
    api
      .get<SettlementResponse>(`/api/trips/${trip.id}/settlement`)
      .then(setData)
      .catch((e) => setError(e.message));
  }, [trip.id, version]);

  async function markPaid(t: Transfer) {
    if (!confirm(`Record that ${t.fromName} paid ${t.toName} ${money(t.amount, trip.currency)}?`)) return;
    const key = `${t.fromUserId}-${t.toUserId}`;
    setBusyKey(key);
    setActionError('');
    try {
      await api.post(`/api/trips/${trip.id}/settlements`, {
        fromUserId: t.fromUserId,
        toUserId: t.toUserId,
        amount: t.amount,
      });
      onChange();
    } catch (e) {
      setActionError((e as Error).message);
    } finally {
      setBusyKey('');
    }
  }

  if (error) return <div className="error">{error}</div>;
  if (!data) return <p className="muted">Loading…</p>;
  const c = trip.currency;

  return (
    <>
      {actionError && <div className="error">{actionError}</div>}
      <h3>Who pays whom</h3>
      {data.transfers.length === 0 ? (
        <div className="card empty">
          <p>🎉 Everyone is settled up.</p>
        </div>
      ) : (
        <ul className="plain transfer-list">
          {data.transfers.map((t) => {
            const key = `${t.fromUserId}-${t.toUserId}`;
            return (
              <li key={key} className="card transfer">
                <div>
                  <strong>{t.fromName}</strong> pays <strong>{t.toName}</strong>
                  <div className="transfer-amount">{money(t.amount, c)}</div>
                </div>
                <button className="btn" disabled={busyKey === key} onClick={() => markPaid(t)}>
                  {busyKey === key ? 'Saving…' : 'Mark as paid'}
                </button>
              </li>
            );
          })}
        </ul>
      )}

      {data.transfers.length > 0 && (
        <>
          <h3>By person</h3>
          <div className="person-grid">
            {data.perMember.map((m) => (
              <div key={m.userId} className="card person">
                <div className="strong">{m.name}</div>
                {m.pays.length === 0 && m.receives.length === 0 && <div className="muted small">Nothing to do</div>}
                {m.pays.map((p) => (
                  <div key={`p${p.toUserId}`} className="neg small">
                    Pays {p.toName} {money(p.amount, c)}
                  </div>
                ))}
                {m.receives.map((r) => (
                  <div key={`r${r.fromUserId}`} className="pos small">
                    Receives {money(r.amount, c)} from {r.fromName}
                  </div>
                ))}
              </div>
            ))}
          </div>
        </>
      )}

      {data.history.length > 0 && (
        <>
          <h3>Payments recorded</h3>
          <ul className="plain history">
            {data.history.map((h) => (
              <li key={h.id} className="muted small">
                ✓ {h.fromName} paid {h.toName} {money(h.amount, c)} · {new Date(h.settledAt).toLocaleString()}
              </li>
            ))}
          </ul>
        </>
      )}
    </>
  );
}
