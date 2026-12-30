import { useId, useRef, useState, type FormEvent } from 'react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { recallErrorText } from '@/hooks/useRecallRoom';

interface RecallEntryFormProps {
  label: string;
  hint?: string;
  submitLabel: string;
  maxLength: number;
  /** One line sends with Enter. */
  field: 'line' | 'text' | 'number';
  autoFocus?: boolean;
  /** Rejects when it was not stored. The text stays in the field then. */
  onSubmit: (text: string) => Promise<void>;
}

/** One field and its button. Nothing typed is lost when saving fails. */
export function RecallEntryForm({
  label,
  hint,
  submitLabel,
  maxLength,
  field,
  autoFocus,
  onSubmit,
}: RecallEntryFormProps) {
  const id = useId();
  const [text, setText] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [isSaving, setIsSaving] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (isSaving || !text.trim()) return;
    setIsSaving(true);
    setError(null);
    try {
      await onSubmit(text.trim());
      setText('');
      // Ready for the next one, an answer say.
      inputRef.current?.focus();
    } catch (failure) {
      setError(recallErrorText(failure, 'Dieser Text lässt sich so nicht speichern.'));
    } finally {
      setIsSaving(false);
    }
  };

  const shared = {
    id,
    value: text,
    maxLength,
    autoFocus,
    // Not disabled: that would close the keyboard of a phone.
    readOnly: isSaving,
    'aria-describedby': hint ? `${id}-hint` : undefined,
    'aria-invalid': error ? true : undefined,
  };

  return (
    <form onSubmit={submit} className="space-y-2">
      <Label htmlFor={id}>{label}</Label>
      {field === 'text' ? (
        // Below 16 px an iPhone zooms into the page.
        <Textarea
          {...shared}
          rows={3}
          className="text-base md:text-sm"
          onChange={(event) => setText(event.target.value)}
        />
      ) : (
        <Input
          {...shared}
          ref={inputRef}
          autoComplete="off"
          enterKeyHint="send"
          {...(field === 'number' && {
            inputMode: 'numeric',
            pattern: '[1-9][0-9]{0,2}',
            title: 'Eine Zahl von 1 bis 999',
          })}
          onChange={(event) => setText(event.target.value)}
        />
      )}
      {hint && (
        <p id={`${id}-hint`} className="text-sm text-muted-foreground">
          {hint}
        </p>
      )}
      {error && (
        <p role="alert" className="text-sm text-danger-strong">
          {error}
        </p>
      )}
      <Button type="submit" size="sm" disabled={isSaving || !text.trim()}>
        {isSaving ? 'Wird gespeichert …' : submitLabel}
      </Button>
    </form>
  );
}
