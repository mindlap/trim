// Date helpers. Some exports are used, some are not — intentional for the
// 'unused exports' discovery prompt.

export function parseISO(s) {
  return new Date(s);
}

export function toISO(d) {
  return new Date(d).toISOString();
}

export function formatHuman(d) {
  return new Date(d).toLocaleDateString();
}

// Unused below this line.

export function addDays(d, n) {
  return new Date(+new Date(d) + n * 86_400_000);
}

export function startOfDay(d) {
  const x = new Date(d);
  x.setHours(0, 0, 0, 0);
  return x;
}

export function diffDays(a, b) {
  return Math.round((+new Date(a) - +new Date(b)) / 86_400_000);
}
