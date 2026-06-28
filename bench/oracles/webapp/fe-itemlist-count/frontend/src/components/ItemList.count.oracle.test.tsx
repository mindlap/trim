import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { ItemList } from "./ItemList";
import { makeItem } from "../test/factory";

const items = [
  makeItem({ id: "i1", title: "Write spec", status: "active" }),
  makeItem({ id: "i2", title: "Review PR", status: "active" }),
  makeItem({ id: "i3", title: "Ship release", status: "archived" }),
  makeItem({ id: "i4", title: "Old chore", status: "archived" }),
];

describe("ItemList active count (oracle)", () => {
  it("counts only active items in the summary", () => {
    render(<ItemList items={items} />);
    // 2 of the 4 items are active; the summary must reflect that.
    expect(screen.getByTestId("item-summary")).toHaveTextContent("2 active items");
  });

  it("shows zero when nothing is active", () => {
    const allArchived = items.map((it) => makeItem({ ...it, status: "archived" }));
    render(<ItemList items={allArchived} />);
    expect(screen.getByTestId("item-summary")).toHaveTextContent("0 active items");
  });
});
