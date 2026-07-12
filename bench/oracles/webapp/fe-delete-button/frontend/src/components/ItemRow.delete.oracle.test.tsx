import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { ItemRow } from "./ItemRow";
import { makeItem } from "../test/factory";

const item = makeItem({ id: "i42", title: "Write spec" });

describe("ItemRow delete button (oracle)", () => {
  it("calls onDelete with the item id when the Delete button is clicked", async () => {
    const onDelete = vi.fn();
    render(
      <ul>
        <ItemRow item={item} onDelete={onDelete} />
      </ul>,
    );
    const button = screen.getByRole("button", { name: /delete/i });
    await userEvent.click(button);
    expect(onDelete).toHaveBeenCalledTimes(1);
    expect(onDelete).toHaveBeenCalledWith("i42");
  });
});
