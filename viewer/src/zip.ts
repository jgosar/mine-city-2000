// Minimal zip reader (also reads .jar files), enough for world zips and texture packs.

export interface ZipEntry {
  name: string;
  read(): Promise<Uint8Array<ArrayBuffer>>;
}

export async function inflate(data: Blob, format: CompressionFormat): Promise<Uint8Array<ArrayBuffer>> {
  return new Uint8Array(await new Response(data.stream().pipeThrough(new DecompressionStream(format))).arrayBuffer());
}

/** Lists the files in a zip from its central directory; contents are only read on demand. */
export async function readZip(file: Blob): Promise<ZipEntry[]> {
  const tailStart = Math.max(0, file.size - 65557); // end record (22 bytes) plus the longest possible comment
  const tail = new DataView(await file.slice(tailStart).arrayBuffer());
  let end = tail.byteLength - 22;
  while (end >= 0 && tail.getUint32(end, true) !== 0x06054b50) end--;
  if (end < 0) throw new Error('This is not a zip file, or it is damaged.');
  const count = tail.getUint16(end + 10, true);
  const size = tail.getUint32(end + 12, true);
  const offset = tail.getUint32(end + 16, true);
  if (offset === 0xffffffff) throw new Error('Zip files over 4 GB are not supported.');

  const dir = new DataView(await file.slice(offset, offset + size).arrayBuffer());
  const text = new TextDecoder();
  const entries: ZipEntry[] = [];
  for (let i = 0, p = 0; i < count; i++) {
    if (p + 46 > dir.byteLength || dir.getUint32(p, true) !== 0x02014b50) throw new Error('The zip file is damaged.');
    const method = dir.getUint16(p + 10, true);
    const packed = dir.getUint32(p + 20, true);
    const nameLength = dir.getUint16(p + 28, true);
    const local = dir.getUint32(p + 42, true);
    const name = text.decode(new Uint8Array(dir.buffer, p + 46, nameLength)).replaceAll('\\', '/');
    p += 46 + nameLength + dir.getUint16(p + 30, true) + dir.getUint16(p + 32, true);
    if (name.endsWith('/')) continue;
    entries.push({
      name,
      async read() {
        const header = new DataView(await file.slice(local, local + 30).arrayBuffer());
        const start = local + 30 + header.getUint16(26, true) + header.getUint16(28, true);
        const data = file.slice(start, start + packed);
        if (method === 0) return new Uint8Array(await data.arrayBuffer());
        if (method === 8) return inflate(data, 'deflate-raw');
        throw new Error(`Unsupported zip compression method ${method}`);
      },
    });
  }
  return entries;
}
