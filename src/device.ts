/** A random ID kept on this device. It replaces a login: only its holder can remove the dot. */
export function deviceSecret(suffix = ''): string {
  const key = 'device' + suffix;
  let id = localStorage.getItem(key);
  if (!id) {
    id = Array.from(crypto.getRandomValues(new Uint8Array(24)), (b) => b.toString(16).padStart(2, '0')).join('');
    localStorage.setItem(key, id);
  }
  return id;
}
