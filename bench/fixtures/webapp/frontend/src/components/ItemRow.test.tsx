import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { ItemRow } from "./ItemRow";
import { makeItem } from "../test/factory";

const item = makeItem({ title: "Write spec", owner: { id: "u1", name: "Alice" } });

describe("ItemRow", () => {
  it("renders the item title", () => {
    render(
      <ul>
        <ItemRow item={item} />
      </ul>,
    );
    expect(screen.getByText("Write spec")).toBeInTheDocument();
  });

  it("renders the owner name via UserBadge", () => {
    render(
      <ul>
        <ItemRow item={item} />
      </ul>,
    );
    expect(screen.getByTestId("user-badge")).toHaveTextContent("Alice");
  });
});
