import { spawn } from "node:child_process";

export interface OpenExternalDeps {
  readonly opener?: (url: string) => void | Promise<void>;
  readonly platform?: NodeJS.Platform;
}

/** Open an http(s) URL in the system browser without shell interpolation. */
export async function openInBrowser(url: string, deps: OpenExternalDeps = {}): Promise<void> {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    throw new Error(`Invalid URL: ${url}`);
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new Error(`Refusing to open non-http(s) URL: ${url}`);
  }
  if (deps.opener !== undefined) {
    await deps.opener(parsed.href);
    return;
  }
  const platform = deps.platform ?? process.platform;
  const command = platform === "darwin" ? "open" : platform === "win32" ? "cmd" : "xdg-open";
  const args = platform === "win32" ? ["/c", "start", "", parsed.href] : [parsed.href];
  await new Promise<void>((resolve, reject) => {
    const child = spawn(command, args, { shell: false, stdio: "ignore" });
    child.once("error", (error) => reject(error));
    child.once("spawn", () => resolve());
  });
}
