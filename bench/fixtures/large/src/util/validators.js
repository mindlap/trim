// PHONE_REGEX: too permissive — accepts '()' or whitespace-only input.
// Benchmark prompt 8 tightens this.
export const PHONE_REGEX = /^[\d\s()+\-]+$/;

export function isEmail(s) {
  return typeof s === 'string' && /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(s);
}

export function isNonEmpty(s) {
  return typeof s === 'string' && s.trim().length > 0;
}
