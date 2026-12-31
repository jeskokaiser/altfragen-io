import { useEffect, useState, type RefObject } from 'react';

/**
 * Says so once a text the user has deleted or hidden is really gone from the card, and
 * puts the focus on the title of its section, because it was on a button of the text.
 * `message` is for a `role="status"`.
 */
export const useLeavingEntry = (
  /** `isConfirmed`: whether the user still stands behind it, so that it was not read again yet. */
  entries: { id: string; isConfirmed: boolean }[],
  headingRef: RefObject<HTMLHeadingElement>,
  hiddenMessage: string,
) => {
  const [leaving, setLeaving] = useState<{ id: string; isHidden: boolean } | null>(null);
  const [message, setMessage] = useState('');

  // Only what the database says counts: somebody else may have confirmed the text
  // meanwhile, and then it stays.
  useEffect(() => {
    if (!leaving) return;
    const entry = entries.find(({ id }) => id === leaving.id);
    if (entry && (leaving.isHidden || entry.isConfirmed)) return; // not read again yet
    setLeaving(null);
    if (entry) return;
    setMessage(leaving.isHidden ? hiddenMessage : 'Gelöscht.');
    // The button is gone, and the focus with it.
    if (document.activeElement === document.body) headingRef.current?.focus();
  }, [leaving, entries, headingRef, hiddenMessage]);

  return {
    message,
    setMessage,
    isLeaving: leaving !== null,
    leave: (id: string, isHidden: boolean) => {
      // Emptied first: the same words twice would not be read out again.
      setMessage('');
      setLeaving({ id, isHidden });
    },
  };
};
