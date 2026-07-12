import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { ItemList } from "./ItemList";
import { makeItem } from "../test/factory";

const items = [
  makeItem({ id: "i1", title: "Write spec", status: "active" }),
  makeItem({ id: "i2", title: "Review PR", status: "active" }),
  makeItem({ id: "i3", title: "Ship release", status: "archived" }),
];

describe("ItemList", () => {
  it("renders one row per item", () => {
    render(<ItemList items={items} />);
    expect(screen.getAllByTestId("item-row")).toHaveLength(3);
  });

  it("renders a summary line", () => {
    render(<ItemList items={items} />);
    expect(screen.getByTestId("item-summary")).toBeInTheDocument();
  });
});
