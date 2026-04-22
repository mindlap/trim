// Thin JSON fetch wrapper used across the codebase.

const BASE = 'https://api.example.com';

export async function fetchJson(path, opts = {}) {
  const res = await fetch(BASE + path, {
    headers: { 'Content-Type': 'application/json', ...(opts.headers || {}) },
    ...opts,
  });
  if (!res.ok) throw new Error(`fetchJson ${path}: ${res.status}`);
  return res.json();
}
