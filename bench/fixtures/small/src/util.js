// Small utility helpers.

export function normalize(value) {
  if (value == null) return '';
  return String(value).trim().toLowerCase();
}

export function slugify(s) {
  return normalize(s).replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
}

export function titleCase(s) {
  return normalize(s)
    .split(/\s+/)
    .map(w => w.charAt(0).toUpperCase() + w.slice(1))
    .join(' ');
}
