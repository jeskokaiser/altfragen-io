import {
  useId,
  useRef,
  type ChangeEvent,
  type FormEvent,
  type ReactNode,
  type RefObject,
} from 'react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { useRecallDraft } from '@/hooks/useRecallDraft';
import { recallErrorText } from '@/hooks/useRecallRoom';

interface RecallEntryFormProps {
  /** Where the draft is kept, see `useRecallDraft`. */
  place: string;
  label: string;
  hint?: string;
  submitLabel: string;
  maxLength: number;
  /** What it means that the database refuses the text itself. */
  invalid?: string;
  /** One line sends with Enter. */
  field: 'line' | 'text' | 'number';
  autoFocus?: boolean;
  isOpen: boolean;
  /** Right below the field, where the keyboard of a phone does not cover it. */
  belowField?: ReactNode;
  /** Gets the focus once the text is stored, instead of the field for the next one. */
  focusAfter?: RefObject<HTMLElement>;
  /** Rejects when it was not stored. The text stays in the field then. */
  onSubmit: (text: string) => Promise<void>;
  /** Once it is stored and the field is empty again. */
  onStored?: () => void;
}

/** One field and its button. What is typed stays until it is stored. */
export function RecallEntryForm({
  place,
  label,
  hint,
  submitLabel,
  maxLength,
  invalid = 'Dieser Text lässt sich so nicht speichern.',
  field,
  autoFocus,
  isOpen,
  belowField,
  focusAfter,
  onSubmit,
  onStored,
}: RecallEntryFormProps) {
  const id = useId();
  const { draft, change, clear } = useRecallDraft(place);
  const formRef = useRef<HTMLFormElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const areaRef = useRef<HTMLTextAreaElement>(null);
  const text = draft.text.trim();

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (draft.isSaving || !isOpen || !text) return;
    // The database counts characters like this, too. A limit on the field itself would
    // cut off a longer text without a word.
    const { length } = [...text];
    if (length > maxLength) {
      change({ error: `Höchstens ${maxLength} Zeichen, das hier sind ${length}.` });
      return;
    }
    change({ isSaving: true, error: undefined });
    try {
      await onSubmit(text);
      // Not when somebody types elsewhere by now.
      if (formRef.current?.contains(document.activeElement)) {
        (focusAfter ?? (field === 'text' ? areaRef : inputRef)).current?.focus();
      }
      clear();
      onStored?.();
    } catch (failure) {
      const error = recallErrorText(failure, invalid);
      change({ isSaving: false, error });
      if (!formRef.current) {
        const start = text.length > 40 ? `${text.slice(0, 40)}…` : text;
        toast.error(`„${start}“: ${error} Der Text steht noch in seinem Feld.`);
      }
    }
  };

  const type = (event: ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) =>
    change({ text: event.target.value, error: undefined });

  const shared = {
    id,
    value: draft.text,
    autoFocus,
    // Not disabled: that would close the keyboard of a phone.
    readOnly: draft.isSaving || !isOpen,
    'aria-describedby': hint ? `${id}-hint` : undefined,
    'aria-invalid': draft.error ? true : undefined,
  };

  return (
    <form ref={formRef} onSubmit={submit} className="space-y-2">
      <Label htmlFor={id}>{label}</Label>
      {field === 'text' ? (
        // Below 16 px an iPhone zooms into the page.
        <Textarea
          {...shared}
          ref={areaRef}
          rows={3}
          className="text-base md:text-sm"
          onChange={type}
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
          onChange={type}
        />
      )}
      {belowField}
      {hint && (
        <p id={`${id}-hint`} className="text-sm text-muted-foreground">
          {hint}
        </p>
      )}
      {draft.error && (
        <p role="alert" className="text-sm text-danger-strong">
          {draft.error}
        </p>
      )}
      {!isOpen && (
        <p role="status" className="text-sm text-muted-foreground">
          Der Raum ist geschlossen. Dein Text bleibt hier stehen, bis du diesen Tab schließt.
        </p>
      )}
      {/* Not disabled while it saves, or the focus would be lost. */}
      <Button type="submit" size="sm" disabled={!isOpen || !text}>
        {draft.isSaving ? 'Wird gespeichert …' : submitLabel}
      </Button>
    </form>
  );
}
