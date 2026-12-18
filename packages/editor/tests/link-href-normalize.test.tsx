import { describe, it, expect, vi, afterEach } from "vitest";
import { render, fireEvent, cleanup } from "@testing-library/react";

import { LinkPopover, normalizeLinkHref } from "../src/components/LinkPopover";

afterEach(() => cleanup());

describe("link popover href normalization (#139)", () => {
  it.each([
    ["example.com", "https://example.com"],
    ["www.example.com/a?b=1#c", "https://www.example.com/a?b=1#c"],
    ["localhost:3000/x", "https://localhost:3000/x"],
    ["example.com:8080", "https://example.com:8080"],
    ["someone@example.com", "mailto:someone@example.com"],
    // Already absolute, or deliberately relative: untouched.
    ["https://example.com", "https://example.com"],
    ["http://example.com", "http://example.com"],
    ["mailto:a@b.co", "mailto:a@b.co"],
    ["tel:+15551234", "tel:+15551234"],
    ["//cdn.example.com/x", "//cdn.example.com/x"],
    ["#section", "#section"],
    ["/docs/page", "/docs/page"],
    ["./page.md", "./page.md"],
    ["../page.md", "../page.md"],
    ["?q=1", "?q=1"],
  ])("%j → %j", (input, expected) => {
    expect(normalizeLinkHref(input)).toBe(expected);
  });

  it("applies the normalized href, not a relative one", () => {
    const onApply = vi.fn();
    const element = document.createElement("a");
    document.body.appendChild(element);
    render(
      <LinkPopover
        open={{ from: 1, to: 5, href: "", element }}
        onApply={onApply}
        onRemove={() => {}}
        onClose={() => {}}
      />,
    );
    const input = document.querySelector<HTMLInputElement>(".hiermark-link-input")!;
    fireEvent.change(input, { target: { value: " example.com " } });
    fireEvent.keyDown(input, { key: "Enter" });
    expect(onApply).toHaveBeenCalledWith(1, 5, "https://example.com");
  });
});
