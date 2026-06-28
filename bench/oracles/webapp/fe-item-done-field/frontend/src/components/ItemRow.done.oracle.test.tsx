import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { ItemRow } from "./ItemRow";
import { makeItem } from "../test/factory";

describe("ItemRow done label (oracle)", () => {
  it("shows 'done' when item.done is true", () => {
    const item = makeItem({ id: "i1", title: "Write spec", done: true });
    render(
      <ul>
        <ItemRow item={item} />
      </ul>,
    );
    expect(screen.getByTestId("item-done")).toHaveTextContent(/^done$/i);
  });

  it("shows 'todo' when item.done is false", () => {
    const item = makeItem({ id: "i2", title: "Review PR", done: false });
    render(
      <ul>
        <ItemRow item={item} />
      </ul>,
    );
    expect(screen.getByTestId("item-done")).toHaveTextContent(/^todo$/i);
  });
});
