// Per-install UI preferences (animations, auto latency, language). Browser storage may be
// unavailable, so every access is guarded and defaults always work.
import { api } from "./api";
import { setHints } from "./hintsFx";
import { type LangPref, setLang } from "./i18n";
import { setPrivacy } from "./privacy";

export type Motion = "rich" | "full" | "reduced" | "off";
/** How a restart shows its progress: a dialog with each step, or just a notice at the bottom. */
export type RestartProgressPref = "dialog" | "toast";
export type Theme = "auto" | "light" | "dark";
/** What closing the window does: ask each time, hide it in the tray, or quit. */
export type CloseAction = "ask" | "tray" | "quit";
/** How much explanatory text the UI shows: every description, or just the option names. */
export type Hints = "full" | "brief";

export interface Prefs {
  motion: Motion;
  autoLatency: boolean;
  /** Detected agents the user chose not to show in the sidebar and search. */
  hiddenAgents: string[];
  /** The sidebar's agent order, dragged by the user; empty until they do. */
  agentOrder: string[];
  /** UI language; "auto" follows the system. */
  lang: LangPref;
  /** Light or dark UI; "auto" follows the system. */
  theme: Theme;
  restartProgress: RestartProgressPref;
  closeAction: CloseAction;
  /** Privacy mode: mask keys, addresses, user folders and conversation text on screen. */
  privacy: boolean;
  /** Look for a new AgentPlus release on GitHub at startup. */
  autoUpdate: boolean;
  /** "brief" hides descriptions and hints (elements with the `hint` class). */
  hints: Hints;
  /** Show the MCP page and the MCP tab of each agent. Display only: configs stay as they are. */
  showMcp: boolean;
  /** Show the skills page and the skills tab of each agent. Display only. */
  showSkills: boolean;
  /** Show the plugins tab of each agent. Display only. */
  showPlugins: boolean;
  /** Show the Claw bridge (WeChat) page. Display only: a running bridge keeps running. */
  showClaw: boolean;
  /** Show the completion notifications page. Display only: notifications keep being sent. */
  showNotify: boolean;
  /** Show the usage page. Display only: the gateway keeps recording usage. */
  showUsage: boolean;
}

const KEY = "agentplus.prefs";
const DEFAULTS: Prefs = { motion: "full", autoLatency: true, hiddenAgents: [], agentOrder: [], lang: "auto", theme: "auto", restartProgress: "dialog", closeAction: "ask", privacy: false, autoUpdate: true, hints: "full", showMcp: true, showSkills: true, showPlugins: true, showClaw: true, showNotify: true, showUsage: true };

export function loadPrefs(): Prefs {
  let p = DEFAULTS;
  try {
    const raw = localStorage.getItem(KEY);
    if (raw) p = normalizePrefs(JSON.parse(raw));
  } catch {
    // Defaults.
  }
  return import.meta.env.MODE === "demo" ? withEmbedPrefs(p, location.search) : p;
}

/**
 * The website's demo build: the page embedding it picks the language and theme in the URL
 * (`?lang=en&theme=dark`). Unknown values are ignored.
 */
export function withEmbedPrefs(p: Prefs, search: string): Prefs {
  const q = new URLSearchParams(search);
  const pick = <T extends string>(v: string | null, ok: readonly T[], d: T): T => (ok.includes(v as T) ? (v as T) : d);
  return { ...p, lang: pick(q.get("lang"), ["auto", "en", "zh"], p.lang), theme: pick(q.get("theme"), ["auto", "light", "dark"], p.theme) };
}

/**
 * Stored prefs with every field checked: a value of the wrong type (an older version's, or
 * one edited by hand) falls back to its default instead of breaking the first render.
 */
export function normalizePrefs(v: unknown): Prefs {
  const o = v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
  const oneOf = <T extends string>(x: unknown, ok: readonly T[], d: T): T => (ok.includes(x as T) ? (x as T) : d);
  const bool = (x: unknown, d: boolean) => (typeof x === "boolean" ? x : d);
  const strings = (x: unknown) => (Array.isArray(x) ? x.filter((s): s is string => typeof s === "string") : []);
  return {
    motion: oneOf(o.motion, ["rich", "full", "reduced", "off"], DEFAULTS.motion),
    autoLatency: bool(o.autoLatency, DEFAULTS.autoLatency),
    hiddenAgents: strings(o.hiddenAgents),
    agentOrder: strings(o.agentOrder),
    lang: oneOf(o.lang, ["auto", "en", "zh"], DEFAULTS.lang),
    theme: oneOf(o.theme, ["auto", "light", "dark"], DEFAULTS.theme),
    restartProgress: oneOf(o.restartProgress, ["dialog", "toast"], DEFAULTS.restartProgress),
    closeAction: oneOf(o.closeAction, ["ask", "tray", "quit"], DEFAULTS.closeAction),
    privacy: bool(o.privacy, DEFAULTS.privacy),
    autoUpdate: bool(o.autoUpdate, DEFAULTS.autoUpdate),
    hints: oneOf(o.hints, ["full", "brief"], DEFAULTS.hints),
    showMcp: bool(o.showMcp, DEFAULTS.showMcp),
    showSkills: bool(o.showSkills, DEFAULTS.showSkills),
    showPlugins: bool(o.showPlugins, DEFAULTS.showPlugins),
    showClaw: bool(o.showClaw, DEFAULTS.showClaw),
    showNotify: bool(o.showNotify, DEFAULTS.showNotify),
    showUsage: bool(o.showUsage, DEFAULTS.showUsage),
  };
}

export function savePrefs(p: Prefs): void {
  try {
    localStorage.setItem(KEY, JSON.stringify(p));
  } catch {
    // Not persisted; the choice still applies for this session.
  }
}

let motion: Motion | null = null;
function applyMotion(m: Motion): void {
  if (motion === m) return;
  const switching = motion !== null && typeof document.getAnimations === "function";
  motion = m;
  // Each level names its own entrance animations (the page title fades at one, drops in at
  // another), and a new animation name replays the entrance on everything already on
  // screen: the title would flash. Animations this switch starts skip to their end, except
  // on elements that were about to animate anyway (text that changed with this click) and
  // looping ones (spinners, the gateway's pulse).
  const starting = switching ? new Set(document.getAnimations().filter((a) => !a.currentTime).map(target)) : null;
  document.documentElement.dataset.motion = m;
  if (!starting) return;
  for (const a of document.getAnimations()) {
    if (a instanceof CSSAnimation && !a.currentTime && a.effect?.getTiming().iterations !== Infinity && !starting.has(target(a))) a.finish();
  }
}
const target = (a: Animation) => (a.effect instanceof KeyframeEffect ? a.effect.target : null);

const systemDark = typeof matchMedia === "function" ? matchMedia("(prefers-color-scheme: dark)") : null;
let theme: Theme = "auto";
const paintTheme = () => {
  const dark = theme === "dark" || (theme === "auto" && !!systemDark?.matches);
  document.documentElement.dataset.theme = dark ? "dark" : "light";
  syncTrayTheme(dark);
};

let trayDark: boolean | null = null;
/**
 * Tells the backend the theme shown, for the single-color tray icon (white on dark, black on
 * light): once per change, and again on the next paint when the call failed.
 */
export function syncTrayTheme(dark: boolean): void {
  if (trayDark === dark) return;
  trayDark = dark;
  api.setTrayDark(dark).catch(() => { if (trayDark === dark) trayDark = null; });
}
// "auto" keeps following the system while the app is open.
systemDark?.addEventListener("change", () => { if (theme === "auto") paintTheme(); });

function applyTheme(t: Theme): void {
  theme = t;
  paintTheme();
}

/** Puts every preference that changes the page into effect (each one is a no-op when unchanged). */
export function applyPrefs(p: Prefs): void {
  applyMotion(p.motion);
  applyTheme(p.theme);
  // CSS hook: `.hint` elements (descriptions, explanations) are hidden in brief mode.
  setHints(p.hints);
  void setLang(p.lang);
  setPrivacy(p.privacy);
}
