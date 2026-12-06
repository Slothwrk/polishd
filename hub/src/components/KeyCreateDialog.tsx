import { useState } from "react";

interface Props {
  plaintext: string | null;
  onDismiss: () => void;
}

export function KeyCreateDialog({ plaintext, onDismiss }: Props) {
  const [copied, setCopied] = useState(false);

  if (!plaintext) return null;

  const handleCopy = async () => {
    try {
      await navigator.clipboard?.writeText(plaintext);
      setCopied(true);
    } catch {
      setCopied(false);
    }
  };

  return (
    <div className="modal-backdrop" role="dialog" aria-modal="true" aria-label="New ingest key">
      <div className="modal-card">
        <h3>Copy your new ingest key</h3>
        <p className="muted">
          This plaintext key is shown once and is never stored in the hub or browser storage.
        </p>
        <code className="secret-box" data-testid="ingest-key-plaintext">
          {plaintext}
        </code>
        <div className="modal-actions">
          <button type="button" onClick={handleCopy}>
            {copied ? "Copied" : "Copy key"}
          </button>
          <button
            type="button"
            className="primary"
            onClick={() => {
              setCopied(false);
              onDismiss();
            }}
          >
            Done
          </button>
        </div>
      </div>
    </div>
  );
}
