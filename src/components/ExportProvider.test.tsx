// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { api } from "../api";
import { t } from "../i18n";
import { setPrivacy } from "../privacy";
import type { ExportSource } from "../services";
import { ExportProviderDialog } from "./ExportProvider";
import { ImportLinkDialog, linkIn } from "./ImportLink";

const src = (over: Partial<ExportSource> = {}): ExportSource => ({
  agent: "codex", provider: "relay", name: "Relay", baseUrl: "https://relay.example.com/v1", api: "responses", hasKey: true, keyHint: null, ...over,
});
const LINK = "agentplus://v1/import?name=Relay";

let host: HTMLDivElement;
let root: Root;
const button = (label: string) => [...host.querySelectorAll("button")].find((b) => b.textContent === label)!;
const click = (el: HTMLElement) => act(async () => { el.click(); });
const writeText = vi.fn();

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  writeText.mockReset().mockResolvedValue(undefined);
  Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText } });
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("ExportProviderDialog", () => {
  const open = async (sources: ExportSource[]) => {
    const exported = vi.spyOn(api, "exportProvider").mockImplementation(async (_a, _p, withKey) => ({ link: LINK + (withKey ? "&apiKey=k" : ""), hasKey: withKey, models: 2 }));
    const flash = vi.fn(), onClose = vi.fn();
    await act(async () => { root.render(<ExportProviderDialog sources={sources} flash={flash} onClose={onClose} />); });
    return { exported, flash, onClose };
  };

  it("copies the link, without the key once that is turned off", async () => {
    const { onClose } = await open([src()]);
    await click(host.querySelector<HTMLElement>("[role=switch]")!);
    await click(button(t("common.copy")));
    expect(writeText).toHaveBeenCalledWith(LINK);
    expect(onClose).toHaveBeenCalled();
  });

  it("includes the key by default, and offers no key switch without one", async () => {
    await open([src()]);
    await click(button(t("common.copy")));
    expect(writeText).toHaveBeenCalledWith(`${LINK}&apiKey=k`);
    act(() => root.unmount());
    root = createRoot(host);
    const { exported } = await open([src({ hasKey: false })]);
    expect(host.querySelector("[role=switch]")).toBeNull();
    expect(exported).toHaveBeenLastCalledWith("codex", "relay", false);
  });

  it("stays open when saving is cancelled or fails", async () => {
    const { onClose, flash } = await open([src()]);
    const save = vi.spyOn(api, "saveProviderExport").mockResolvedValueOnce(null).mockRejectedValueOnce("disk full").mockResolvedValueOnce("saved");
    await click(button(t("exportProvider.save")));
    expect(onClose).not.toHaveBeenCalled();
    await click(button(t("exportProvider.save")));
    expect(host.textContent).toContain("disk full");
    expect(onClose).not.toHaveBeenCalled();
    await click(button(t("exportProvider.save")));
    expect(save).toHaveBeenCalledTimes(3);
    expect(flash).toHaveBeenCalledWith("saved");
    expect(onClose).toHaveBeenCalled();
  });

  it("says so when the key can't be read", async () => {
    vi.spyOn(api, "exportProvider").mockResolvedValue({ link: LINK, hasKey: false, models: 0 });
    await act(async () => { root.render(<ExportProviderDialog sources={[src()]} flash={vi.fn()} onClose={vi.fn()} />); });
    expect(host.textContent).toContain(t("exportProvider.keyUnreadable"));
    const sw = host.querySelector<HTMLButtonElement>("[role=switch]")!;
    expect([sw.getAttribute("aria-checked"), sw.disabled]).toEqual(["false", true]);
  });

  it("hides the address in privacy mode", async () => {
    setPrivacy(true);
    try {
      await open([src()]);
      expect(host.textContent).not.toContain("relay.example.com");
    } finally {
      act(() => setPrivacy(false));
    }
  });

  it("exports the group picked from several", async () => {
    const { exported } = await open([src(), src({ provider: "second", name: "Second" })]);
    await click(host.querySelector<HTMLElement>(".dd-btn")!);
    await click([...document.querySelectorAll<HTMLElement>("[role=option]")].find((o) => o.textContent!.includes("Second"))!);
    expect(exported).toHaveBeenLastCalledWith("codex", "second", true);
  });

  it("stays open when the clipboard refuses", async () => {
    writeText.mockRejectedValue(new Error("denied"));
    const { onClose, flash } = await open([src()]);
    await click(button(t("common.copy")));
    expect(host.textContent).toContain(t("common.copyFailed"));
    expect(onClose).not.toHaveBeenCalled();
    expect(flash).not.toHaveBeenCalled();
  });

  it("can't copy what couldn't be exported", async () => {
    vi.spyOn(api, "exportProvider").mockRejectedValue("gone");
    await act(async () => { root.render(<ExportProviderDialog sources={[src()]} flash={vi.fn()} onClose={vi.fn()} />); });
    expect(host.textContent).toContain("gone");
    expect(button(t("common.copy")).disabled).toBe(true);
  });
});

describe("importing a file", () => {
  it("finds the link among other lines", () => {
    expect(linkIn(`\r\nnotes\r\n  ${LINK}  \r\n`)).toBe(LINK);
    expect(linkIn("CCSwitch://v1/import?x")).toBe("CCSwitch://v1/import?x");
    expect(linkIn(" nothing ")).toBe("nothing");
  });

  it("imports the chosen file's link", async () => {
    const item = { request: null, mcp: null, error: null };
    const parse = vi.spyOn(api, "parseImportLink").mockResolvedValue(item);
    const onImport = vi.fn();
    await act(async () => { root.render(<ImportLinkDialog onImport={onImport} onClose={vi.fn()} />); });
    const input = host.querySelector<HTMLInputElement>("input[type=file]")!;
    const text = `${LINK}\n`;
    Object.defineProperty(input, "files", { value: [{ slice: () => ({ text: async () => text }) }] });
    await act(async () => { input.dispatchEvent(new Event("change", { bubbles: true })); });
    expect(parse).toHaveBeenCalledWith(LINK);
    expect(onImport).toHaveBeenCalledWith(item);
  });

  it("drops a link that is read after the dialog was closed", async () => {
    let done!: (v: Awaited<ReturnType<typeof api.parseImportLink>>) => void;
    vi.spyOn(api, "parseImportLink").mockReturnValue(new Promise((r) => { done = r; }));
    const onImport = vi.fn();
    await act(async () => { root.render(<ImportLinkDialog onImport={onImport} onClose={vi.fn()} />); });
    const box = host.querySelector("textarea")!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(box, `note\n${LINK}`);
      box.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await click(button(t("importLink.next")));
    expect(api.parseImportLink).toHaveBeenCalledWith(LINK);
    act(() => root.unmount());
    root = createRoot(host);
    await act(async () => { done({ request: null, mcp: null, error: null }); });
    expect(onImport).not.toHaveBeenCalled();
  });
});
