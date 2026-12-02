import { useCallback, useEffect, useRef, useState } from 'react';
import { useAuth } from '../auth';
import { api, money, type SettlementResponse, type Transfer, type Trip } from '../api';

export function SettleTab({ trip, version, onChange }: { trip: Trip; version: number; onChange: () => void }) {
  const { user } = useAuth();
  const [data, setData] = useState<SettlementResponse | null>(null);
  const [error, setError] = useState('');
  const [busyKey, setBusyKey] = useState('');
  // A ref, not state: it changes at once, so a second click before React re-renders is ignored.
  const busy = useRef(false);

  const load = useCallback(() => {
    return api
      .get<SettlementResponse>(`/api/trips/${trip.id}/settlement`)
      .then((d) => {
        setData(d);
        setError('');
      })
      .catch((e) => setError((e as Error).message));
  }, [trip.id]);

  useEffect(() => {
    void load();
  }, [load, version]);

  /** Runs one payment action at a time. Transfers are refetched whether it succeeded or not. */
  async function perform(key: string, action: () => Promise<unknown>) {
    if (busy.current) return;
    busy.current = true;
    setBusyKey(key);
    setError('');
    let failure = '';
    try {
      await action();
    } catch (e) {
      failure = (e as Error).message;
    }
    busy.current = false;
    setBusyKey('');
    await load();
    if (failure) setError(failure);
    else onChange();
  }

  function markPaid(t: Transfer) {
    if (busy.current) return;
    if (!confirm(`Record that ${t.fromName} paid ${t.toName} ${money(t.amount, trip.currency)}?`)) return;
    void perform(`pay-${t.fromUserId}-${t.toUserId}`, () =>
      api.post(`/api/trips/${trip.id}/settlements`, {
        fromUserId: t.fromUserId,
        toUserId: t.toUserId,
        amount: t.amount,
      }),
    );
  }

  function undo(h: { id: number; fromName: string; toName: string; amount: string }) {
    if (busy.current) return;
    if (!confirm(`Undo the recorded payment of ${money(h.amount, trip.currency)} from ${h.fromName} to ${h.toName}?`)) return;
    void perform(`undo-${h.id}`, () => api.del(`/api/trips/${trip.id}/settlements/${h.id}`));
  }

  if (!data) return error ? <div className="error">{error}</div> : <p className="muted">Loading…</p>;
  const c = trip.currency;
  // The server makes the final call; this only hides the button for people who would be refused.
  const canUndo = (h: { createdBy: number | null; fromUserId: number; toUserId: number }) =>
    !!user && [h.createdBy, h.fromUserId, h.toUserId, trip.ownerId].includes(user.id);

  return (
    <>
      {error && <div className="error">{error}</div>}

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
                <button
                  className="btn"
                  disabled={busyKey !== ''}
                  onClick={() => markPaid(t)}
                >
                  {busyKey === `pay-${key}` ? 'Saving…' : 'Mark as paid'}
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
                {canUndo(h) && (
                  <button
                    className="link-btn neg small"
                    disabled={busyKey !== ''}
                    onClick={() => undo(h)}
                  >
                    {busyKey === `undo-${h.id}` ? 'Undoing…' : 'Undo'}
                  </button>
                )}
              </li>
            ))}
          </ul>
        </>
      )}
    </>
  );
}
