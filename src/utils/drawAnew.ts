/** Enough to read an ECG on a large screen, and a few hundred kilobytes at most. */
const LONGEST_EDGE = 1600;

/** As large as it may be, with the same proportions. A small image is not made larger. */
export const fittingSize = (width: number, height: number) => {
  const scale = Math.min(1, LONGEST_EDGE / Math.max(width, height));
  return {
    width: Math.max(1, Math.round(width * scale)),
    height: Math.max(1, Math.round(height * scale)),
  };
};

/**
 * Draws a picked image anew: smaller, always as a JPEG, and without anything a camera has
 * written into the file, such as place, time and device. It keeps only what one can see,
 * the right way up. Rejects what the browser cannot open.
 */
export const drawAnew = async (file: Blob): Promise<Blob> => {
  const url = URL.createObjectURL(file);
  try {
    const image = new Image();
    image.src = url;
    await image.decode();
    // An SVG can come without a size.
    if (!image.naturalWidth || !image.naturalHeight) throw new Error('drawAnew: no size');

    const canvas = document.createElement('canvas');
    Object.assign(canvas, fittingSize(image.naturalWidth, image.naturalHeight));
    const context = canvas.getContext('2d');
    if (!context) throw new Error('drawAnew: no canvas');
    // A JPEG has no transparency, and would show black instead.
    context.fillStyle = 'white';
    context.fillRect(0, 0, canvas.width, canvas.height);
    context.imageSmoothingQuality = 'high';
    context.drawImage(image, 0, 0, canvas.width, canvas.height);

    const drawn = await new Promise<Blob | null>((resolve) =>
      canvas.toBlob(resolve, 'image/jpeg', 0.85),
    );
    if (!drawn) throw new Error('drawAnew: nothing drawn');
    return drawn;
  } finally {
    URL.revokeObjectURL(url);
  }
};
