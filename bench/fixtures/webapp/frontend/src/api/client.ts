import type { Item, NewItem, User } from "../types";

const BASE_URL = "/api";

async function handle<T>(res: Response): Promise<T> {
  if (!res.ok) {
    throw new Error(`Request failed: ${res.status}`);
  }
  return (await res.json()) as T;
}

export async function listItems(): Promise<Item[]> {
  const res = await fetch(`${BASE_URL}/items`);
  return handle<Item[]>(res);
}

export async function getItem(id: string): Promise<Item> {
  const res = await fetch(`${BASE_URL}/items/${id}`);
  return handle<Item>(res);
}

export async function createItem(input: NewItem): Promise<Item> {
  const res = await fetch(`${BASE_URL}/items`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(input),
  });
  return handle<Item>(res);
}

export async function deleteItem(id: string): Promise<void> {
  const res = await fetch(`${BASE_URL}/items/${id}`, { method: "DELETE" });
  if (!res.ok) {
    throw new Error(`Request failed: ${res.status}`);
  }
}

const alice: User = { id: "u1", name: "Alice" };
const bob: User = { id: "u2", name: "Bob" };

// Seed data used by tests and local development.
export const mockItems: Item[] = [
  { id: "i1", title: "Write spec", status: "active", owner: alice },
  { id: "i2", title: "Review PR", status: "active", owner: bob },
  { id: "i3", title: "Ship release", status: "archived", owner: alice },
];
