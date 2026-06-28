import type { Item, User } from "../types";

export function makeUser(overrides: Partial<User> = {}): User {
  return { id: "u1", name: "Alice", ...overrides };
}

// Build an Item for tests. Cast through unknown so that adding new required
// fields to Item does not force every call site to be updated; tests that
// care about a specific field pass it explicitly via `overrides`.
export function makeItem(overrides: Partial<Item> = {}): Item {
  const base = {
    id: "i1",
    title: "Write spec",
    status: "active",
    owner: makeUser(),
  };
  return { ...base, ...overrides } as unknown as Item;
}
