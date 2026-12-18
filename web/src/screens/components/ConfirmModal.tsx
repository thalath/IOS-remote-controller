import { useEffect, useRef } from "preact/hooks";

export interface ConfirmModalProps {
  open: boolean;
  title: string;
  description?: string;
  confirmLabel: string;
  cancelLabel?: string;
  tone?: "danger" | "warn";
  onCancel: () => void;
  onConfirm: () => void;
}

export function ConfirmModal({
  open,
  title,
  description,
  confirmLabel,
  cancelLabel = "Cancel",
  tone = "danger",
  onCancel,
  onConfirm,
}: ConfirmModalProps) {
  const cancelBtnRef = useRef<HTMLButtonElement | null>(null);

  useEffect(() => {
    if (!open) {
      return;
    }

    cancelBtnRef.current?.focus();

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        onCancel();
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => {
      window.removeEventListener("keydown", handleKeyDown);
    };
  }, [onCancel, open]);

  if (!open) {
    return null;
  }

  const confirmBtnClass =
    tone === "warn" ? "btn btn-warn" : "btn btn-danger";

  return (
    <div
      class="modal-backdrop"
      data-testid="confirm-modal-backdrop"
      role="presentation"
      onClick={onCancel}
    >
      <section
        class="confirm-modal"
        data-testid="confirm-modal"
        role="dialog"
        aria-modal="true"
        aria-labelledby="confirm-modal-title"
        aria-describedby={description ? "confirm-modal-desc" : undefined}
        onClick={(event) => event.stopPropagation()}
      >
        <h2 id="confirm-modal-title" class="confirm-modal__title">
          {title}
        </h2>
        {description && (
          <p id="confirm-modal-desc" class="confirm-modal__desc">
            {description}
          </p>
        )}
        <div class="confirm-modal__actions">
          <button
            ref={cancelBtnRef}
            type="button"
            class="btn btn-secondary"
            data-testid="confirm-modal-cancel"
            onClick={onCancel}
          >
            {cancelLabel}
          </button>
          <button
            type="button"
            class={confirmBtnClass}
            data-testid="confirm-modal-confirm"
            onClick={onConfirm}
          >
            {confirmLabel}
          </button>
        </div>
      </section>
    </div>
  );
}
