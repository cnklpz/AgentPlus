// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Modal } from "./Modal";

let host: HTMLDivElement;
let root: Root;
const bg = (label: string) => document.querySelector(`.modal[aria-label="${label}"]`)?.parentElement ?? null;
const render = (inner: boolean, outerClose = () => undefined as void, innerClose = () => undefined as void) => act(async () => {
  root.render(
    <Modal label="outer" onClose={outerClose}>
      {inner && <Modal label="inner" onClose={innerClose}>text</Modal>}
    </Modal>,
  );
});

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

describe("a dialog opened from another dialog", () => {
  it("is a sibling layer on <body>, never inside the other's backdrop", async () => {
    await render(true);
    expect(bg("outer")!.parentElement).toBe(host);
    expect(bg("inner")!.parentElement).toBe(document.body);
    expect(bg("outer")!.contains(bg("inner"))).toBe(false);
    // Same z-index: the later one in the document is on top.
    expect(bg("outer")!.compareDocumentPosition(bg("inner")!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();

    await render(false);
    expect(bg("inner")).toBeNull();
    expect(bg("outer")).not.toBeNull();
  });

  it("closes alone, on a backdrop press or Esc", async () => {
    const outer = vi.fn(), inner = vi.fn();
    await render(false, outer, inner);
    await render(true, outer, inner);
    await act(async () => { bg("inner")!.dispatchEvent(new MouseEvent("mousedown", { bubbles: true })); });
    expect(inner).toHaveBeenCalledTimes(1);
    await act(async () => { document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })); });
    expect(inner).toHaveBeenCalledTimes(2);
    expect(outer).not.toHaveBeenCalled();
  });
});
