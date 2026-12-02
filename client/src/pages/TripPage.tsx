import { useCallback, useEffect, useState } from 'react';
import { Link, NavLink, useNavigate, useParams } from 'react-router-dom';
import { api, money, type Trip } from '../api';
import { useAuth } from '../auth';
import { BalancesTab } from '../components/BalancesTab';
import { ExpensesTab } from '../components/ExpensesTab';
import { MembersTab } from '../components/MembersTab';
import { SettleTab } from '../components/SettleTab';

const TABS = [
  { key: 'expenses', label: 'Expenses', icon: '🧾' },
  { key: 'balances', label: 'Balances', icon: '⚖️' },
  { key: 'settle', label: 'Settle up', icon: '🤝' },
  { key: 'members', label: 'Members', icon: '👥' },
] as const;

export function TripPage() {
  const params = useParams();
  const tripId = Number(params.id);
  const tab = (params['*'] || 'expenses').split('/')[0];
  const { user } = useAuth();
  const navigate = useNavigate();
  const [trip, setTrip] = useState<Trip | null>(null);
  const [error, setError] = useState('');
  // Bumped after any change so every tab refetches its data.
  const [version, setVersion] = useState(0);
  const refresh = useCallback(() => setVersion((v) => v + 1), []);

  useEffect(() => {
    api
      .get<{ trip: Trip }>(`/api/trips/${tripId}`)
      .then((r) => setTrip(r.trip))
      .catch((e) => setError(e.message));
  }, [tripId, version]);

  if (error) {
    return (
      <div className="card empty">
        <p className="error">{error}</p>
        <Link to="/">Back to my trips</Link>
      </div>
    );
  }
  if (!trip || !user) return <p className="muted">Loading…</p>;
  const isOwner = trip.ownerId === user.id;

  async function deleteTrip() {
    if (!confirm(`Delete "${trip!.name}" and all its expenses? This cannot be undone.`)) return;
    try {
      await api.del(`/api/trips/${tripId}`);
      navigate('/');
    } catch (e) {
      alert((e as Error).message);
    }
  }

  return (
    <div className="trip-page">
      <Link to="/" className="muted small back">
        ← My trips
      </Link>
      <div className="page-head">
        <div>
          <h1>{trip.name}</h1>
          {trip.description && <p className="muted small">{trip.description}</p>}
        </div>
        <div className="trip-total big">{money(trip.totalSpend, trip.currency)}</div>
      </div>

      <nav className="tabs">
        {TABS.map((t) => (
          <NavLink key={t.key} to={`/trips/${tripId}/${t.key}`} className={() => (tab === t.key ? 'tab active' : 'tab')}>
            <span className="tab-icon" aria-hidden>
              {t.icon}
            </span>
            <span>{t.label}</span>
          </NavLink>
        ))}
      </nav>

      <section className="tab-body">
        {tab === 'expenses' && <ExpensesTab trip={trip} user={user} version={version} onChange={refresh} />}
        {tab === 'balances' && <BalancesTab trip={trip} version={version} />}
        {tab === 'settle' && <SettleTab trip={trip} version={version} onChange={refresh} />}
        {tab === 'members' && (
          <MembersTab trip={trip} isOwner={isOwner} onChange={refresh} onDeleteTrip={deleteTrip} />
        )}
      </section>
    </div>
  );
}
