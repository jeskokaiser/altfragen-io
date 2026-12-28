/**
 * Copies a picked file into memory before it is uploaded. Safari 26.5 and later
 * can send a file straight from disk as an empty request body
 * (https://bugs.webkit.org/show_bug.cgi?id=319985).
 */
export const readIntoMemory = async (file: File): Promise<File> =>
  new File([await file.arrayBuffer()], file.name, { type: file.type });
