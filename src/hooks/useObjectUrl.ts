import { useEffect, useState } from 'react';

/** An address for a file in memory, to show it in an `<img>`. Good while the view is there. */
export const useObjectUrl = (file: Blob | undefined) => {
  const [url, setUrl] = useState<string>();
  useEffect(() => {
    if (!file) return;
    const created = URL.createObjectURL(file);
    setUrl(created);
    return () => {
      setUrl(undefined);
      URL.revokeObjectURL(created);
    };
  }, [file]);
  return url;
};
