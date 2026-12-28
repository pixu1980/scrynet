import { homedir } from "node:os";
import { join } from "node:path";

/**
 * Resolve the XDG config directory for ScryNet.
 * Unset or empty XDG_CONFIG_HOME falls back to ~/.config.
 */
export function resolveConfigDir(env: NodeJS.ProcessEnv, home: string = homedir()): string {
  const xdg = env.XDG_CONFIG_HOME;
  const base = xdg && xdg.length > 0 ? xdg : join(home, ".config");
  return join(base, "scrynet");
}

/**
 * Resolve the XDG state directory for ScryNet.
 * Unset or empty XDG_STATE_HOME falls back to ~/.local/state.
 */
export function resolveStateDir(env: NodeJS.ProcessEnv, home: string = homedir()): string {
  const xdg = env.XDG_STATE_HOME;
  const base = xdg && xdg.length > 0 ? xdg : join(home, ".local", "state");
  return join(base, "scrynet");
}
