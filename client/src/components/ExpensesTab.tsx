import { useState } from 'react';
import { CATEGORIES, CATEGORY_ICONS, money, type Expense, type Trip, type User } from '../api';
import { useApi } from '../useApi';
import { ExpenseDetail } from './ExpenseDetail';
import { ExpenseForm } from './ExpenseForm';

interface Props {
  trip: Trip;
  user: User;
  version: number;
  onChange: () => void;
}

export function ExpensesTab({ trip, user, version, onChange }: Props) {
  const [category, setCategory] = useState('');
  const [payerId, setPayerId] = useState('');
  const [adding, setAdding] = useState(false);
  const [viewing, setViewing] = useState<Expense | null>(null);
  const [editing, setEditing] = useState<Expense | null>(null);

  const q = new URLSearchParams();
  if (category) q.set('category', category);
  if (payerId) q.set('payerId', payerId);
  // A changed filter changes the URL, so the hook refetches and ignores responses for older filters.
  const { data, error, loading } = useApi<{ expenses: Expense[] }>(`/api/trips/${trip.id}/expenses?${q}`, [version]);
  const expenses = data?.expenses ?? null;

  const canEdit = (e: Expense) => e.createdBy === user.id || trip.ownerId === user.id;

  return (
    <>
      <div className="toolbar">
        <select value={category} onChange={(e) => setCategory(e.target.value)} aria-label="Filter by category">
          <option value="">All categories</option>
          {CATEGORIES.map((c) => (
            <option key={c} value={c}>
              {CATEGORY_ICONS[c]} {c}
            </option>
          ))}
        </select>
        <select value={payerId} onChange={(e) => setPayerId(e.target.value)} aria-label="Filter by payer">
          <option value="">Anyone paid</option>
          {trip.members.map((m) => (
            <option key={m.id} value={m.id}>
              {m.name}
            </option>
          ))}
        </select>
        <button className="btn primary" onClick={() => setAdding(true)}>
          + Add expense
        </button>
      </div>

      {error && <div className="error">{error}</div>}
      {loading && expenses !== null && <p className="muted small">Updating…</p>}
      {expenses?.length === 0 && (
        <div className="card empty">
          <p>No expenses {category || payerId ? 'match these filters' : 'yet'}.</p>
        </div>
      )}
      <ul className="expense-list">
        {expenses?.map((e) => (
          <li key={e.id}>
            <button className="card expense-row" onClick={() => setViewing(e)}>
              <span className="cat-icon" title={e.category}>
                {CATEGORY_ICONS[e.category] ?? '📦'}
              </span>
              <span className="expense-main">
                <span className="expense-desc">{e.description}</span>
                <span className="muted small">
                  {e.expenseDate} · paid by {e.payerId === user.id ? 'you' : e.payerName}
                </span>
              </span>
              <span className="expense-amount">{money(e.amount, trip.currency)}</span>
              {e.receiptUrl ? (
                <img className="thumb" src={e.receiptUrl} alt="Receipt" loading="lazy" />
              ) : (
                <span className="thumb placeholder" aria-hidden />
              )}
            </button>
          </li>
        ))}
      </ul>

      {adding && (
        <ExpenseForm
          trip={trip}
          user={user}
          onClose={() => setAdding(false)}
          onSaved={() => {
            setAdding(false);
            onChange();
          }}
        />
      )}
      {editing && (
        <ExpenseForm
          trip={trip}
          user={user}
          expense={editing}
          onClose={() => setEditing(null)}
          onSaved={() => {
            setEditing(null);
            onChange();
          }}
        />
      )}
      {viewing && (
        <ExpenseDetail
          expense={viewing}
          currency={trip.currency}
          canEdit={canEdit(viewing)}
          onClose={() => setViewing(null)}
          onEdit={() => {
            setEditing(viewing);
            setViewing(null);
          }}
          onDeleted={() => {
            setViewing(null);
            onChange();
          }}
        />
      )}
    </>
  );
}
