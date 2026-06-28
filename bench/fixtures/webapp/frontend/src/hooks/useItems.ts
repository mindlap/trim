import { useCallback, useEffect, useState } from "react";
import type { Item } from "../types";
import { deleteItem as apiDeleteItem, listItems } from "../api/client";

export interface UseItemsResult {
  items: Item[];
  loading: boolean;
  error: string | null;
  remove: (id: string) => Promise<void>;
}

export function useItems(initial?: Item[]): UseItemsResult {
  const [items, setItems] = useState<Item[]>(initial ?? []);
  const [loading, setLoading] = useState<boolean>(initial === undefined);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (initial !== undefined) {
      return;
    }
    let cancelled = false;
    setLoading(true);
    listItems()
      .then((data) => {
        if (!cancelled) {
          setItems(data);
          setError(null);
        }
      })
      .catch((err: unknown) => {
        if (!cancelled) {
          setError(err instanceof Error ? err.message : "Unknown error");
        }
      })
      .finally(() => {
        if (!cancelled) {
          setLoading(false);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [initial]);

  const remove = useCallback(async (id: string) => {
    await apiDeleteItem(id);
    setItems((prev) => prev.filter((it) => it.id !== id));
  }, []);

  return { items, loading, error, remove };
}
