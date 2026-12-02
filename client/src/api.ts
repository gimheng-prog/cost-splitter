export interface User {
  id: number;
  name: string;
  email: string;
}
/** Emails are only sent to the trip owner and for the viewer's own row, so `email` is optional. */
export interface Member {
  id: number;
  name: string;
  email?: string;
  joined_at: string;
}
export interface TripSummary {
  id: number;
  name: string;
  description: string | null;
  startDate: string | null;
  endDate: string | null;
  currency: string;
  ownerId: number;
  totalSpend: string;
  memberCount: number;
}
export interface Trip extends Omit<TripSummary, 'memberCount'> {
  members: Member[];
}
export interface Participant {
  userId: number;
  name: string;
  shareAmount: string;
}
export interface Expense {
  id: number;
  tripId: number;
  description: string;
  amount: string;
  category: string;
  expenseDate: string;
  receiptUrl: string | null;
  payerId: number;
  payerName: string;
  createdBy: number;
  createdAt: string;
  participants: Participant[];
}
export interface Balance {
  userId: number;
  name: string;
  paid: string;
  share: string;
  settled: string;
  net: string;
}
export interface Transfer {
  fromUserId: number;
  fromName: string;
  toUserId: number;
  toName: string;
  amount: string;
}
export interface SettlementResponse {
  currency: string;
  transfers: Transfer[];
  perMember: {
    userId: number;
    name: string;
    pays: { toUserId: number; toName: string; amount: string }[];
    receives: { fromUserId: number; fromName: string; amount: string }[];
  }[];
  history: (Transfer & { id: number; settledAt: string; createdBy: number | null })[];
}

export const CATEGORIES = ['Food', 'Transport', 'Accommodation', 'Activities', 'Shopping', 'Other'] as const;
export const CATEGORY_ICONS: Record<string, string> = {
  Food: '🍜',
  Transport: '🚕',
  Accommodation: '🏨',
  Activities: '🎟️',
  Shopping: '🛍️',
  Other: '📦',
};

export class ApiError extends Error {
  constructor(public status: number, message: string) {
    super(message);
  }
}

async function request<T>(method: string, url: string, body?: unknown): Promise<T> {
  const init: RequestInit = { method, credentials: 'same-origin' };
  if (body instanceof FormData) {
    init.body = body;
  } else if (body !== undefined) {
    init.body = JSON.stringify(body);
    init.headers = { 'Content-Type': 'application/json' };
  }
  const res = await fetch(url, init);
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new ApiError(res.status, data.error ?? `Request failed (${res.status})`);
  return data as T;
}

export const api = {
  get: <T>(url: string) => request<T>('GET', url),
  post: <T>(url: string, body?: unknown) => request<T>('POST', url, body),
  put: <T>(url: string, body?: unknown) => request<T>('PUT', url, body),
  del: <T>(url: string) => request<T>('DELETE', url),
};

export function money(amount: string | number, currency: string) {
  const n = Number(amount);
  try {
    return new Intl.NumberFormat(undefined, { style: 'currency', currency }).format(n);
  } catch {
    return `${currency} ${n.toFixed(2)}`;
  }
}
