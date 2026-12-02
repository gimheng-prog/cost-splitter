import { useEffect, useState, type FormEvent } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { api, money, type Trip, type TripSummary } from '../api';
import { Modal } from '../components/Modal';

export function DashboardPage() {
  const [trips, setTrips] = useState<TripSummary[] | null>(null);
  const [error, setError] = useState('');
  const [creating, setCreating] = useState(false);

  useEffect(() => {
    api
      .get<{ trips: TripSummary[] }>('/api/trips')
      .then((r) => setTrips(r.trips))
      .catch((e) => setError(e.message));
  }, []);

  return (
    <>
      <div className="page-head">
        <h1>My trips</h1>
        <button className="btn primary" onClick={() => setCreating(true)}>
          + Create trip
        </button>
      </div>
      {error && <div className="error">{error}</div>}
      {trips === null && !error && <p className="muted">Loading…</p>}
      {trips?.length === 0 && (
        <div className="card empty">
          <p>No trips yet.</p>
          <p className="muted small">Create one and add your friends by email.</p>
        </div>
      )}
      <ul className="trip-list">
        {trips?.map((t) => (
          <li key={t.id}>
            <Link to={`/trips/${t.id}`} className="card trip-card">
              <div>
                <div className="trip-name">{t.name}</div>
                <div className="muted small">
                  {formatRange(t.startDate, t.endDate)}
                  {formatRange(t.startDate, t.endDate) && ' · '}
                  {t.memberCount} {t.memberCount === 1 ? 'member' : 'members'}
                </div>
              </div>
              <div className="trip-total">{money(t.totalSpend, t.currency)}</div>
            </Link>
          </li>
        ))}
      </ul>
      {creating && <CreateTripModal onClose={() => setCreating(false)} />}
    </>
  );
}

function formatRange(start: string | null, end: string | null) {
  if (!start && !end) return '';
  if (start && end) return `${start} → ${end}`;
  return start ?? end ?? '';
}

function CreateTripModal({ onClose }: { onClose: () => void }) {
  const navigate = useNavigate();
  const [form, setForm] = useState({ name: '', description: '', startDate: '', endDate: '', currency: 'SGD' });
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const set = (k: keyof typeof form) => (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) =>
    setForm({ ...form, [k]: e.target.value });

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError('');
    try {
      const r = await api.post<{ trip: Trip }>('/api/trips', form);
      navigate(`/trips/${r.trip.id}`);
    } catch (err) {
      setError((err as Error).message);
      setBusy(false);
    }
  }

  return (
    <Modal title="Create trip" onClose={onClose}>
      <form className="form" onSubmit={submit}>
        <label>
          Trip name
          <input value={form.name} onChange={set('name')} required maxLength={200} placeholder="Bangkok 2026" />
        </label>
        <label>
          Description
          <textarea value={form.description} onChange={set('description')} rows={2} />
        </label>
        <div className="row">
          <label>
            Start date
            <input type="date" value={form.startDate} onChange={set('startDate')} />
          </label>
          <label>
            End date
            <input type="date" value={form.endDate} onChange={set('endDate')} />
          </label>
        </div>
        <label>
          Base currency
          <input
            value={form.currency}
            onChange={(e) => setForm({ ...form, currency: e.target.value.toUpperCase() })}
            maxLength={3}
            pattern="[A-Za-z]{3}"
            required
          />
        </label>
        {error && <div className="error">{error}</div>}
        <button className="btn primary" disabled={busy}>
          {busy ? 'Creating…' : 'Create trip'}
        </button>
      </form>
    </Modal>
  );
}
