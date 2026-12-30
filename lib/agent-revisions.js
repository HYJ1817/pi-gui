// A valid checksum alone cannot distinguish a restored older snapshot.
// Share this witness across requests in one host. Another writer may advance
// the revision, but the same revision must always mean the same contents.
export function rememberRevision(pins, key, revision, checksum) {
  const known = pins.get(key);
  if (known && (revision < known.revision || revision === known.revision && checksum !== known.checksum)) return false;
  pins.set(key, { revision, checksum });
  return true;
}
