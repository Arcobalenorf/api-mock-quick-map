import { t } from "../../i18n";
import { AlertTriangle, GitBranch, Layers } from "lucide-react";
import { useId, useLayoutEffect, useRef, useState } from "react";

export interface DialogAction {
  title: string;
  message: string;
  confirm: string;
  destructive?: boolean;
  input?: { label: string; value: string };
  onConfirm: (name: string) => void;
}

export function ActionDialog({ action, onDismiss }: { action: DialogAction; onDismiss: () => void }) {
  const modal = useRef<HTMLDialogElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const title = useId();
  const description = useId();
  const [name, setName] = useState(action.input?.value ?? "");
  useLayoutEffect(() => {
    const node = modal.current;
    node?.showModal();
    input.current?.select();
    return () => node?.close();
  }, []);
  const Icon = action.destructive ? AlertTriangle : action.input ? Layers : GitBranch;
  return (
    <dialog
      className={"action-dialog" + (action.destructive ? " destructive" : "")}
      ref={modal}
      aria-labelledby={title}
      aria-describedby={description}
      onKeyDown={(event) => event.stopPropagation()}
      onCancel={(event) => {
        event.preventDefault();
        onDismiss();
      }}
    >
      <form
        onSubmit={(event) => {
          event.preventDefault();
          if (action.input && !name.trim()) return;
          onDismiss();
          action.onConfirm(name.trim());
        }}
      >
        <div className="dialog-heading">
          <span>
            <Icon size={17} />
          </span>
          <h2 id={title}>{action.title}</h2>
        </div>
        <p id={description}>{action.message}</p>
        {action.input && (
          <label>
            {action.input.label}
            <input
              autoFocus
              ref={input}
              value={name}
              onChange={(event) => setName(event.target.value)}
              required
            />
          </label>
        )}
        <div className="dialog-actions">
          <button type="button" className="secondary-button" onClick={onDismiss}>
            {t("取消")}
          </button>
          <button type="submit" className="primary-button" disabled={!!action.input && !name.trim()}>
            {action.confirm}
          </button>
        </div>
      </form>
    </dialog>
  );
}
