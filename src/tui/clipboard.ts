// The image of the system clipboard, saved as a PNG file. Terminals paste text only,
// so this asks the system: AppleScript on macOS, wl-paste or xclip on Linux.
import { existsSync, mkdirSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { home } from "../core/config.ts";

export function clipboardImage(): { path?: string; problem?: string } {
  const dir = join(home(), "pastes");
  mkdirSync(dir, { recursive: true });
  const path = join(dir, `paste-${Date.now()}.png`);
  if (process.platform === "darwin") {
    const script = ["try", "set png to the clipboard as «class PNGf»", `set f to open for access POSIX file "${path}" with write permission`, "write png to f", "close access f", "on error", 'return "none"', "end try"];
    Bun.spawnSync(["osascript", ...script.flatMap((line) => ["-e", line])], { stderr: "ignore" });
  } else {
    const tool = Bun.which("wl-paste") ? ["wl-paste", "--type", "image/png"] : Bun.which("xclip") ? ["xclip", "-selection", "clipboard", "-t", "image/png", "-o"] : undefined;
    if (!tool) return { problem: "Pasting an image needs wl-paste or xclip on this system. You can also type the path of an image file." };
    const out = Bun.spawnSync(tool, { stderr: "ignore" });
    if (out.exitCode === 0 && out.stdout.length) writeFileSync(path, out.stdout);
  }
  return existsSync(path) && statSync(path).size > 0 ? { path } : { problem: "No image in the clipboard." };
}

/** Words of a typed line, where a path may be quoted or have its spaces escaped (what a terminal writes when a file is dropped on it). */
export function words(text: string): string[] {
  return [...text.matchAll(/"([^"]*)"|'([^']*)'|((?:\\.|[^\s\\])+)/g)].map((m) => m[1] ?? m[2] ?? m[3]!.replace(/\\(.)/g, "$1"));
}
