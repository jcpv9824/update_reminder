// Only inspect bounded ZIP directory metadata. Never open or expand Office content.
export function officeContainerMatches(bytes: Buffer, expected: string): boolean {
  if (bytes.length < 22 || bytes.readUInt32LE(0) !== 0x04034b50) return false;
  let end = -1;
  for (let at = bytes.length - 22; at >= Math.max(0, bytes.length - 65_557); at--) {
    if (bytes.readUInt32LE(at) === 0x06054b50 && at + 22 + bytes.readUInt16LE(at + 20) === bytes.length) { end = at; break; }
  }
  if (end < 0 || bytes.readUInt32LE(end + 4) !== 0) return false;
  const count = bytes.readUInt16LE(end + 10), directorySize = bytes.readUInt32LE(end + 12);
  const directory = bytes.readUInt32LE(end + 16);
  if (!count || count > 4096 || bytes.readUInt16LE(end + 8) !== count || directory + directorySize !== end) return false;
  const paths = new Set<string>();
  let pos = directory;
  for (let i = 0; i < count; i++) {
    if (pos + 46 > end || bytes.readUInt32LE(pos) !== 0x02014b50 || (bytes.readUInt16LE(pos + 8) & 0x41) || bytes.readUInt16LE(pos + 34) !== 0) return false;
    const nameLen = bytes.readUInt16LE(pos + 28), local = bytes.readUInt32LE(pos + 42);
    const next = pos + 46 + nameLen + bytes.readUInt16LE(pos + 30) + bytes.readUInt16LE(pos + 32);
    if (!nameLen || next > end || local + 30 + nameLen > directory || bytes.readUInt32LE(local) !== 0x04034b50 ||
      (bytes.readUInt16LE(local + 6) & 0x41) || bytes.readUInt16LE(local + 26) !== nameLen) return false;
    const localEnd = local + 30 + nameLen + bytes.readUInt16LE(local + 28) + bytes.readUInt32LE(pos + 20);
    if (localEnd > directory) return false;
    const name = bytes.subarray(pos + 46, pos + 46 + nameLen);
    if (!name.equals(bytes.subarray(local + 30, local + 30 + nameLen))) return false;
    const path = name.toString("utf8").toLowerCase();
    if (path.startsWith("/") || path.includes("\\") || path.split("/").includes("..") ||
        /[\x00-\x1f\ufffd]/.test(path) || /(?:^|\/)vbaproject(?:signature)?\.bin$/.test(path) || paths.has(path)) return false;
    paths.add(path); pos = next;
  }
  return pos === end && paths.has("[content_types].xml") && paths.has(expected);
}
