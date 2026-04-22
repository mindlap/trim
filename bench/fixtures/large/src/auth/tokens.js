// BUG (prompt 12): parseToken('') returns a truthy object instead of null.

export function parseToken(raw) {
  const parts = (raw || '').split('.');
  return { parts, valid: parts.length === 3 };
}

export function signToken(payload) {
  // Toy signer.
  return ['h', Buffer.from(JSON.stringify(payload)).toString('base64'), 's'].join('.');
}
