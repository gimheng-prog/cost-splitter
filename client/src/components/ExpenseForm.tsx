import { useMemo, useState, type FormEvent } from 'react';
import { api, CATEGORIES, CATEGORY_ICONS, money, type Expense, type Trip, type User } from '../api';
import { Modal } from './Modal';
import { shrinkImage } from '../shrinkImage';

type SplitMode = 'equal' | 'amount' | 'percent';

interface Props {
  trip: Trip;
  user: User;
  expense?: Expense;
  onClose: () => void;
  onSaved: () => void;
}

const MAX_RAW_PHOTO_BYTES = 25 * 1024 * 1024;
const today = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};

function looksEqual(e: Expense) {
  const cents = e.participants.map((p) => Math.round(Number(p.shareAmount) * 100));
  return Math.max(...cents) - Math.min(...cents) <= 1;
}

export function ExpenseForm({ trip, user, expense, onClose, onSaved }: Props) {
  const [description, setDescription] = useState(expense?.description ?? '');
  const [amount, setAmount] = useState(expense?.amount ?? '');
  const [payerId, setPayerId] = useState(String(expense?.payerId ?? user.id));
  const [expenseDate, setExpenseDate] = useState(expense?.expenseDate ?? today());
  const [category, setCategory] = useState(expense?.category ?? 'Food');
  const [receipt, setReceipt] = useState<File | null>(null);
  const [removeReceipt, setRemoveReceipt] = useState(false);
  const [participants, setParticipants] = useState<number[]>(
    expense ? expense.participants.map((p) => p.userId) : trip.members.map((m) => m.id),
  );
  const [splitMode, setSplitMode] = useState<SplitMode>(expense && !looksEqual(expense) ? 'amount' : 'equal');
  const [shares, setShares] = useState<Record<number, string>>(
    expense ? Object.fromEntries(expense.participants.map((p) => [p.userId, p.shareAmount])) : {},
  );
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  // Compared with the form as first opened, so Modal can confirm before discarding changes.
  const snapshot = JSON.stringify([description, amount, payerId, expenseDate, category, receipt?.name, removeReceipt, participants, splitMode, shares]);
  const [initialSnapshot] = useState(snapshot);

  const total = Number(amount) || 0;
  const customSum = useMemo(
    () => participants.reduce((sum, id) => sum + (Number(shares[id]) || 0), 0),
    [participants, shares],
  );
  const target = splitMode === 'percent' ? 100 : total;
  const remaining = Math.round((target - customSum) * 100) / 100;
  // Percentages must sum to exactly 100 (the server allows only floating-point noise); amounts within a cent.
  const balanced = splitMode === 'percent' ? Math.abs(100 - customSum) < 1e-9 : Math.abs(remaining) <= 0.01;

  function toggle(id: number) {
    setParticipants((p) => (p.includes(id) ? p.filter((x) => x !== id) : [...p, id]));
  }

  function onFile(e: React.ChangeEvent<HTMLInputElement>) {
    const f = e.target.files?.[0] ?? null;
    setError('');
    if (f && !['image/jpeg', 'image/png'].includes(f.type)) {
      setError('Receipt must be a JPG or PNG image');
      e.target.value = '';
      return;
    }
    if (f && f.size > MAX_RAW_PHOTO_BYTES) {
      setError('Photo must be 25 MB or smaller');
      e.target.value = '';
      return;
    }
    setReceipt(f);
  }

  async function submit(e: FormEvent) {
    e.preventDefault();
    setError('');
    if (!/^\d+(\.\d{1,2})?$/.test(amount) || Number(amount) <= 0) {
      return setError('Amount must be greater than 0 with at most 2 decimal places');
    }
    if (participants.length === 0) return setError('Pick at least one person to share this cost');
    if (splitMode !== 'equal' && !balanced) {
      return setError(splitMode === 'percent' ? 'Percentages must add up to 100%' : 'Custom amounts must add up to the total');
    }
    const fd = new FormData();
    fd.set('description', description);
    fd.set('amount', amount);
    fd.set('payerId', payerId);
    fd.set('expenseDate', expenseDate);
    fd.set('category', category);
    fd.set('participants', JSON.stringify(participants));
    fd.set('splitMode', splitMode);
    if (splitMode !== 'equal') {
      fd.set('shares', JSON.stringify(Object.fromEntries(participants.map((id) => [id, shares[id] ?? '']))));
    }
    if (removeReceipt) fd.set('removeReceipt', 'true');
    setBusy(true);
    try {
      if (receipt) fd.set('receipt', await shrinkImage(receipt));
      if (expense) await api.put(`/api/expenses/${expense.id}`, fd);
      else await api.post(`/api/trips/${trip.id}/expenses`, fd);
      onSaved();
    } catch (err) {
      setError((err as Error).message);
      setBusy(false);
    }
  }

  const equalShare = participants.length ? total / participants.length : 0;

  return (
    <Modal title={expense ? 'Edit expense' : 'Add expense'} onClose={onClose} dirty={snapshot !== initialSnapshot}>
      <form className="form" onSubmit={submit}>
        <label>
          Item description
          <input
            value={description}
            onChange={(e) => setDescription(e.target.value)}
            required
            maxLength={500}
            placeholder="Dinner at hawker centre"
          />
        </label>
        <div className="row">
          <label>
            Amount ({trip.currency})
            <input
              inputMode="decimal"
              value={amount}
              onChange={(e) => setAmount(e.target.value)}
              required
              placeholder="0.00"
            />
          </label>
          <label>
            Date
            <input type="date" value={expenseDate} onChange={(e) => setExpenseDate(e.target.value)} required />
          </label>
        </div>
        <div className="row">
          <label>
            Paid by
            <select value={payerId} onChange={(e) => setPayerId(e.target.value)}>
              {trip.members.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.id === user.id ? `${m.name} (you)` : m.name}
                </option>
              ))}
            </select>
          </label>
          <label>
            Category
            <select value={category} onChange={(e) => setCategory(e.target.value)}>
              {CATEGORIES.map((c) => (
                <option key={c} value={c}>
                  {CATEGORY_ICONS[c]} {c}
                </option>
              ))}
            </select>
          </label>
        </div>

        <label>
          <span>Receipt photo (JPG or PNG). Large photos are shrunk automatically before upload.</span>
          <input type="file" accept="image/jpeg,image/png" onChange={onFile} />
        </label>
        {expense?.receiptUrl && !receipt && (
          <label className="check">
            <input type="checkbox" checked={removeReceipt} onChange={(e) => setRemoveReceipt(e.target.checked)} />
            Remove current receipt
          </label>
        )}

        <fieldset>
          <legend>Split</legend>
          <div className="segmented">
            {(['equal', 'amount', 'percent'] as SplitMode[]).map((m) => (
              <button
                type="button"
                key={m}
                className={splitMode === m ? 'active' : ''}
                onClick={() => {
                  // Shares mean different things per mode (amount vs percent), so start clean on a change.
                  if (m !== splitMode) {
                    setSplitMode(m);
                    setShares({});
                  }
                }}
              >
                {m === 'equal' ? 'Equally' : m === 'amount' ? 'By amount' : 'By %'}
              </button>
            ))}
          </div>
          <ul className="plain participants">
            {trip.members.map((m) => {
              const on = participants.includes(m.id);
              return (
                <li key={m.id} className="participant">
                  <label className="check">
                    <input type="checkbox" checked={on} onChange={() => toggle(m.id)} />
                    {m.name}
                  </label>
                  {on && splitMode === 'equal' && (
                    <span className="muted small">{money(equalShare, trip.currency)}</span>
                  )}
                  {on && splitMode !== 'equal' && (
                    <input
                      className="share-input"
                      inputMode="decimal"
                      aria-label={`Share for ${m.name}`}
                      value={shares[m.id] ?? ''}
                      onChange={(e) => {
                        const value = e.target.value;
                        setShares((prev) => ({ ...prev, [m.id]: value }));
                      }}
                      placeholder={splitMode === 'percent' ? '%' : '0.00'}
                    />
                  )}
                </li>
              );
            })}
          </ul>
          {splitMode !== 'equal' && (
            <p className={balanced ? 'muted small' : 'error small'}>
              {balanced
                ? 'Adds up correctly.'
                : splitMode === 'percent'
                  ? `${remaining > 0 ? remaining + '% left' : -remaining + '% over'}`
                  : `${money(Math.abs(remaining), trip.currency)} ${remaining > 0 ? 'left to assign' : 'over the total'}`}
            </p>
          )}
        </fieldset>

        {error && <div className="error">{error}</div>}
        <button className="btn primary" disabled={busy}>
          {busy ? 'Saving…' : expense ? 'Save changes' : 'Add expense'}
        </button>
      </form>
    </Modal>
  );
}
