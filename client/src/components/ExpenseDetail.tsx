import { useState } from 'react';
import { api, CATEGORY_ICONS, money, type Expense } from '../api';
import { Modal } from './Modal';

interface Props {
  expense: Expense;
  currency: string;
  canEdit: boolean;
  onClose: () => void;
  onEdit: () => void;
  onDeleted: () => void;
}

export function ExpenseDetail({ expense: e, currency, canEdit, onClose, onEdit, onDeleted }: Props) {
  const [error, setError] = useState('');

  async function remove() {
    if (!confirm(`Delete "${e.description}"?`)) return;
    try {
      await api.del(`/api/expenses/${e.id}`);
      onDeleted();
    } catch (err) {
      setError((err as Error).message);
    }
  }

  return (
    <Modal title={e.description} onClose={onClose}>
      <dl className="details">
        <dt>Amount</dt>
        <dd className="strong">{money(e.amount, currency)}</dd>
        <dt>Paid by</dt>
        <dd>{e.payerName}</dd>
        <dt>Date</dt>
        <dd>{e.expenseDate}</dd>
        <dt>Category</dt>
        <dd>
          {CATEGORY_ICONS[e.category]} {e.category}
        </dd>
        <dt>Split</dt>
        <dd>
          <ul className="plain">
            {e.participants.map((p) => (
              <li key={p.userId} className="split-line">
                <span>{p.name}</span>
                <span>{money(p.shareAmount, currency)}</span>
              </li>
            ))}
          </ul>
        </dd>
      </dl>
      {e.receiptUrl ? (
        <a href={e.receiptUrl} target="_blank" rel="noreferrer">
          <img className="receipt" src={e.receiptUrl} alt={`Receipt for ${e.description}`} />
        </a>
      ) : (
        <p className="muted small">No receipt attached.</p>
      )}
      {error && <div className="error">{error}</div>}
      {canEdit && (
        <div className="actions">
          <button className="btn" onClick={onEdit}>
            Edit
          </button>
          <button className="btn danger" onClick={remove}>
            Delete
          </button>
        </div>
      )}
    </Modal>
  );
}
