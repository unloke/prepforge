// A file's text. PGN's own character set is Latin-1 and older databases still
// write it, so bytes that are no UTF-8 are read as Windows-1252; a file saved as
// "Unicode" on Windows says so in its first two bytes.
export async function readTextFile(file) {
  const bytes = new Uint8Array(await file.arrayBuffer());
  const mark = bytes[0] << 8 | bytes[1];
  if (mark === 0xfffe) return new TextDecoder("utf-16le").decode(bytes);
  if (mark === 0xfeff) return new TextDecoder("utf-16be").decode(bytes);
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return new TextDecoder("windows-1252").decode(bytes);
  }
}
