// Colors of the terminal interface. A theme is a handful of colors; every
// component takes its styles from here.
import type { EditorTheme, MarkdownTheme, SelectListTheme } from "@earendil-works/pi-tui";

type Palette = { accent: string; text: string; muted: string; dim: string; success: string; warning: string; error: string; userBg: string; addBg: string; removeBg: string };

const PALETTES: Record<string, Palette> = {
  // zinc and electric blue: the colors of Harness Maxxing
  harness: { accent: "#3b82f6", text: "#e4e4e7", muted: "#a1a1aa", dim: "#71717a", success: "#22c55e", warning: "#f59e0b", error: "#ef4444", userBg: "#27272a", addBg: "#052e16", removeBg: "#450a0a" },
  dark: { accent: "#22d3ee", text: "#e5e5e5", muted: "#a3a3a3", dim: "#737373", success: "#4ade80", warning: "#fbbf24", error: "#f87171", userBg: "#262626", addBg: "#14532d", removeBg: "#7f1d1d" },
  light: { accent: "#2563eb", text: "#18181b", muted: "#52525b", dim: "#71717a", success: "#15803d", warning: "#b45309", error: "#b91c1c", userBg: "#f4f4f5", addBg: "#dcfce7", removeBg: "#fee2e2" },
};
export const THEMES = Object.keys(PALETTES);

const plain = !!process.env.NO_COLOR;
const rgb = (hex: string) => [1, 3, 5].map((i) => Number.parseInt(hex.slice(i, i + 2), 16)).join(";");
const fg = (hex: string) => (text: string) => (plain ? text : `\x1b[38;2;${rgb(hex)}m${text}\x1b[39m`);
const bg = (hex: string) => (text: string) => (plain ? text : `\x1b[48;2;${rgb(hex)}m${text}\x1b[49m`);
const sgr = (on: number, off: number) => (text: string) => (plain ? text : `\x1b[${on}m${text}\x1b[${off}m`);

export type Theme = ReturnType<typeof makeTheme>;

function makeTheme(name: string) {
  const p = PALETTES[name] ?? PALETTES.harness!;
  const bold = sgr(1, 22);
  const italic = sgr(3, 23);
  const t = {
    name: PALETTES[name] ? name : "harness",
    accent: fg(p.accent),
    text: fg(p.text),
    muted: fg(p.muted),
    dim: fg(p.dim),
    success: fg(p.success),
    warning: fg(p.warning),
    error: fg(p.error),
    bold,
    italic,
    userBg: bg(p.userBg),
    added: (text: string) => bg(p.addBg)(fg(p.success)(text)),
    removed: (text: string) => bg(p.removeBg)(fg(p.error)(text)),
  };
  const select: SelectListTheme = { selectedPrefix: t.accent, selectedText: (s) => t.accent(bold(s)), description: t.dim, scrollInfo: t.dim, noMatch: t.dim };
  const editor: EditorTheme = { borderColor: t.dim, selectList: select };
  const markdown: MarkdownTheme = {
    heading: (s) => t.accent(bold(s)),
    link: t.accent,
    linkUrl: t.dim,
    code: t.warning,
    codeBlock: t.text,
    codeBlockBorder: t.dim,
    quote: (s) => t.muted(italic(s)),
    quoteBorder: t.dim,
    hr: t.dim,
    listBullet: t.accent,
    bold,
    italic,
    strikethrough: sgr(9, 29),
    underline: sgr(4, 24),
  };
  return { ...t, select, editor, markdown };
}

export let theme: Theme = makeTheme("harness");
export const setTheme = (name: string | undefined): Theme => (theme = makeTheme(name ?? "harness"));

const BIG = [
  "███╗   ███╗ █████╗ ██╗  ██╗██╗  ██╗██╗███╗   ██╗ ██████╗ ",
  "████╗ ████║██╔══██╗╚██╗██╔╝╚██╗██╔╝██║████╗  ██║██╔════╝ ",
  "██╔████╔██║███████║ ╚███╔╝  ╚███╔╝ ██║██╔██╗ ██║██║  ███╗",
  "██║╚██╔╝██║██╔══██║ ██╔██╗  ██╔██╗ ██║██║╚██╗██║██║   ██║",
  "██║ ╚═╝ ██║██║  ██║██╔╝ ██╗██╔╝ ██╗██║██║ ╚████║╚██████╔╝",
  "╚═╝     ╚═╝╚═╝  ╚═╝╚═╝  ╚═╝╚═╝  ╚═╝╚═╝╚═╝  ╚═══╝ ╚═════╝ ",
];
// The mascot, in half blocks: six lines, as tall as the letters.
const PET = [
  "   ███████████   ",
  "▄▄▄██▄█████▄██▄▄▄",
  "▀▀▀███████████▀▀▀",
  "   ███████████   ",
  "   ██▀██▀██▀██   ",
  "   ▀▀ ▀▀ ▀▀ ▀▀   ",
];
const GLOW = "#22d3ee";
const mix = (a: string, b: string, t: number) => `#${[1, 3, 5].map((i) => Math.round(Number.parseInt(a.slice(i, i + 2), 16) * (1 - t) + Number.parseInt(b.slice(i, i + 2), 16) * t).toString(16).padStart(2, "0")).join("")}`;

/** The start screen: the mascot beside the large letters when the terminal is wide enough, beside the name when it
 *  is not, the name alone in a very narrow one. Shaded from the accent color. */
export function banner(width: number, details: string[] = []): string[] {
  const accent = (PALETTES[theme.name] ?? PALETTES.harness!).accent;
  const shade = (lines: string[]) => lines.map((line, i) => fg(mix(accent, GLOW, i / (lines.length - 1)))(line));
  const tagline = theme.dim("A coding agent for your terminal, with any API key");
  const pet = shade(PET);
  let art = [theme.accent(theme.bold("MAXXING CODE"))];
  if (width >= PET[0]!.length + BIG[0]!.length + 7) {
    const big = shade(BIG);
    art = [...pet.map((line, i) => `${line}   ${big[i]}`), `${" ".repeat(PET[0]!.length + 3)}${theme.bold(fg(GLOW)("C O D E"))}  ${tagline}`];
  } else if (width >= PET[0]!.length + 20) {
    const side = ["", "", theme.bold(fg(GLOW)("MAXXING CODE")), tagline, "", ""];
    art = pet.map((line, i) => `${line}   ${side[i]}`);
  }
  return ["", ...art, "", ...details.map((d) => theme.dim(d)), ""].map((line) => `  ${line}`);
}
