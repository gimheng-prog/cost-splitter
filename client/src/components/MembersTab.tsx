import { useState, type FormEvent } from 'react';
import { api, type Trip } from '../api';

interface Props {
  trip: Trip;
  isOwner: boolean;
  onChange: () => void;
  onDeleteTrip: () => Promise<void>;
}

export function MembersTab({ trip, isOwner, onChange, onDeleteTrip }: Props) {
  const [email, setEmail] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  async function add(e: FormEvent) {
    e.preventDefault();
    setError('');
    setBusy(true);
    try {
      await api.post(`/api/trips/${trip.id}/members`, { email });
      setEmail('');
      onChange();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function deleteTrip() {
    setError('');
    try {
      await onDeleteTrip();
    } catch (err) {
      setError((err as Error).message);
    }
  }

  async function remove(userId: number, name: string) {
    if (!confirm(`Remove ${name} from this trip?`)) return;
    setError('');
    try {
      await api.del(`/api/trips/${trip.id}/members/${userId}`);
      onChange();
    } catch (err) {
      setError((err as Error).message);
    }
  }

  return (
    <>
      <ul className="plain member-list">
        {trip.members.map((m) => (
          <li key={m.id} className="card member">
            <span className="avatar" aria-hidden>
              {m.name.slice(0, 1).toUpperCase()}
            </span>
            <span className="member-main">
              <span>
                {m.name} {m.id === trip.ownerId && <span className="badge">Owner</span>}
              </span>
              {m.email && <span className="muted small">{m.email}</span>}
            </span>
            {isOwner && m.id !== trip.ownerId && (
              <button className="link-btn danger-text" onClick={() => remove(m.id, m.name)}>
                Remove
              </button>
            )}
          </li>
        ))}
      </ul>
      {error && <div className="error">{error}</div>}
      {isOwner ? (
        <>
          <form className="inline-form" onSubmit={add}>
            <input
              type="email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="friend@example.com"
              required
              aria-label="Member email"
            />
            <button className="btn primary" disabled={busy}>
              Add member
            </button>
          </form>
          <p className="muted small">Friends need to register first, then add them by their email.</p>
          <button className="btn danger" onClick={deleteTrip}>
            Delete trip
          </button>
        </>
      ) : (
        <p className="muted small">Only the trip owner can add or remove members.</p>
      )}
    </>
  );
}
