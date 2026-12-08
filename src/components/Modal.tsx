import { useEffect, useId, useRef, type FormEventHandler, type ReactNode } from "react";

export function Modal({ title, busy, onCancel, children, form }: {
  title: string;
  busy: boolean;
  onCancel: () => void;
  children: ReactNode;
  form?: { onSubmit: FormEventHandler<HTMLFormElement>; noValidate?: boolean; actions: ReactNode; feedback?: ReactNode };
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const titleId = useId();

  useEffect(() => {
    const dialog = ref.current;
    const opener = document.activeElement;
    dialog?.showModal();
    return () => {
      dialog?.close();
      queueMicrotask(() => {
        if (opener instanceof HTMLElement && opener.isConnected && document.activeElement === document.body) {
          opener.focus({ preventScroll: true });
        }
      });
    };
  }, []);

  return (
    <dialog ref={ref} className={form ? "modal modal--editor" : "modal"} aria-labelledby={titleId} onCancel={(event) => {
      event.preventDefault();
      if (!busy) onCancel();
    }}>
      <h2 id={titleId}>{title}</h2>
      {form ? <form className="modal__form" noValidate={form.noValidate} onSubmit={form.onSubmit}>
        <div className="modal__body">{children}</div>
        <footer className="modal__footer">
          {form.feedback}
          <div className="modal__actions">{form.actions}</div>
        </footer>
      </form> : children}
    </dialog>
  );
}
