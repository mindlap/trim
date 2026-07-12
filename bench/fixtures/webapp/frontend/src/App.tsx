import { useItems } from "./hooks/useItems";
import { ItemList } from "./components/ItemList";
import { mockItems } from "./api/client";

export function App() {
  const { items, loading, error, remove } = useItems(mockItems);

  if (loading) {
    return <p>Loading…</p>;
  }
  if (error) {
    return <p role="alert">{error}</p>;
  }

  return (
    <main>
      <h1>Items</h1>
      <ItemList items={items} onDelete={remove} />
    </main>
  );
}

export default App;
