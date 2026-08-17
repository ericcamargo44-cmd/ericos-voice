import { useEffect, useRef, useState } from "react";

import {
  looksLikeWorkoutImport,
  normalizeTextMessage,
  TEXT_MESSAGE_LIMIT,
} from "../lib/textComposer";
import "./TextComposer.css";

type TextComposerProps = {
  prefill: string;
  pending: boolean;
  error: string;
  onSubmit: (text: string) => Promise<void>;
  onImportWorkout: (text: string) => void;
  onPrefillConsumed: () => void;
};

export default function TextComposer({
  prefill,
  pending,
  error,
  onSubmit,
  onImportWorkout,
  onPrefillConsumed,
}: TextComposerProps) {
  const [value, setValue] = useState("");
  const textareaRef = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    if (!prefill) return;
    setValue(prefill.slice(0, TEXT_MESSAGE_LIMIT));
    onPrefillConsumed();
    textareaRef.current?.focus();
  }, [prefill, onPrefillConsumed]);

  const importSuggested = looksLikeWorkoutImport(value);

  async function submit() {
    const text = normalizeTextMessage(value);
    if (!text || pending || importSuggested) return;
    await onSubmit(text);
    setValue("");
  }

  return (
    <section className="text-composer" aria-labelledby="text-composer-heading">
      <div className="composer-heading">
        <div>
          <p className="eyebrow">Text interaction</p>
          <h2 id="text-composer-heading">Ask Luna</h2>
        </div>
        <span>{value.length}/{TEXT_MESSAGE_LIMIT}</span>
      </div>
      <textarea
        ref={textareaRef}
        value={value}
        maxLength={TEXT_MESSAGE_LIMIT}
        rows={3}
        placeholder="Ask a question, log a set, or request analysis…"
        aria-describedby="composer-help"
        disabled={pending}
        onChange={(event) => setValue(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === "Enter" && !event.shiftKey) {
            event.preventDefault();
            void submit();
          }
        }}
      />
      <div className="composer-actions">
        <p id="composer-help">Enter sends. Shift+Enter adds a line.</p>
        <button
          type="button"
          className="primary-button compact-button"
          disabled={!normalizeTextMessage(value) || pending || importSuggested}
          onClick={() => void submit()}
        >
          {pending ? "Luna is thinking…" : "Send"}
        </button>
      </div>
      {importSuggested && (
        <div className="composer-suggestion" role="status">
          <p>This looks like a workout note. Preview it before saving.</p>
          <button type="button" className="secondary-button compact-button"
            onClick={() => onImportWorkout(value)}>
            Import as workout
          </button>
        </div>
      )}
      {error && <p className="error-message" role="alert">{error}</p>}
    </section>
  );
}
