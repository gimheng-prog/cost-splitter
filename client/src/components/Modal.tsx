import { useEffect, useRef, type ReactNode } from 'react';

const FOCUSABLE =
  'a[href], button:not([disabled]), input:not([disabled]):not([type="hidden"]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

interface Props {
  title: string;
  onClose: () => void;
  /** Set when a form has unsaved changes. Escape and the close button then ask before closing. */
  dirty?: boolean;
  children: ReactNode;
}

/**
 * Accessible dialog. Focus moves into it on open and returns to the opener on close, Tab cycles
 * inside it, and it does not close on a backdrop click (so typed input is never lost by accident).
 */
export function Modal({ title, onClose, dirty = false, children }: Readonly<Props>) {
  const dialogRef = useRef<HTMLDivElement>(null);
  // Keep the latest values in refs so the listeners below are set up once per open.
  const onCloseRef = useRef(onClose);
  const dirtyRef = useRef(dirty);
  useEffect(() => {
    onCloseRef.current = onClose;
    dirtyRef.current = dirty;
  });

  function requestClose() {
    if (dirtyRef.current && !window.confirm('Discard changes?')) return;
    onCloseRef.current();
  }

  // Open: move focus into the dialog (first form field, otherwise the first control), restore on close.
  useEffect(() => {
    const dialog = dialogRef.current;
    const opener = document.activeElement as HTMLElement | null;
    const field =
      dialog?.querySelector<HTMLElement>('input:not([disabled]):not([type="hidden"]), select:not([disabled]), textarea:not([disabled])') ??
      dialog?.querySelector<HTMLElement>(FOCUSABLE) ??
      dialog;
    field?.focus();
    document.body.style.overflow = 'hidden';
    return () => {
      document.body.style.overflow = '';
      opener?.focus?.();
    };
  }, []);

  // Escape closes, and Tab / Shift+Tab stay inside the dialog.
  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if (e.key === 'Escape') {
        e.preventDefault();
        requestClose();
        return;
      }
      const dialog = dialogRef.current;
      if (e.key !== 'Tab' || !dialog) return;
      const items = Array.from(dialog.querySelectorAll<HTMLElement>(FOCUSABLE));
      if (items.length === 0) {
        e.preventDefault();
        dialog.focus();
        return;
      }
      const first = items[0];
      const last = items.at(-1);
      const active = document.activeElement;
      const outside = !active || !dialog.contains(active);
      if (e.shiftKey && (active === first || outside || active === dialog)) {
        e.preventDefault();
        last?.focus();
      } else if (!e.shiftKey && (active === last || outside)) {
        e.preventDefault();
        first.focus();
      }
    }
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
    // requestClose reads only refs, so this listener is registered once per open.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return (
    <div className="modal-backdrop">
      <div className="modal" role="dialog" aria-modal="true" aria-label={title} ref={dialogRef} tabIndex={-1}>
        <div className="modal-head">
          <h2>{title}</h2>
          <button className="icon-btn" onClick={requestClose} aria-label="Close">
            ✕
          </button>
        </div>
        <div className="modal-body">{children}</div>
      </div>
    </div>
  );
}
