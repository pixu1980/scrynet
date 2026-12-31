export const THEME_NAMES = ["mono", "ansi", "brand"] as const;
export type ThemeName = (typeof THEME_NAMES)[number];

export type ThemeRole =
  | "foreground"
  | "secondary"
  | "brand"
  | "link"
  | "focus"
  | "warning"
  | "error"
  | "success"
  | "visited"
  | "border"
  | "surface"
  | "surfaceRaised"
  | "selected"
  | "canvas"
  | "onAccent";

export interface RoleStyle {
  readonly open: string;
  readonly close: string;
}

export interface Theme {
  readonly name: ThemeName;
  readonly colored: boolean;
  readonly roles: Record<ThemeRole, RoleStyle>;
}

const EMPTY: RoleStyle = { open: "", close: "" };
const FG_CLOSE = "\x1b[39m";
const BG_CLOSE = "\x1b[49m";

function isThemeName(value: unknown): value is ThemeName {
  return value === "mono" || value === "ansi" || value === "brand";
}

export { isThemeName };

function allRoles(partial: Partial<Record<ThemeRole, RoleStyle>>): Record<ThemeRole, RoleStyle> {
  const roles: ThemeRole[] = [
    "foreground",
    "secondary",
    "brand",
    "link",
    "focus",
    "warning",
    "error",
    "success",
    "visited",
    "border",
    "surface",
    "surfaceRaised",
    "selected",
    "canvas",
    "onAccent",
  ];
  const result = {} as Record<ThemeRole, RoleStyle>;
  for (const role of roles) {
    result[role] = partial[role] ?? EMPTY;
  }
  return result;
}

function ansiFg(code: number): RoleStyle {
  return { open: `\x1b[${code}m`, close: FG_CLOSE };
}

function hexRgb(hex: string): readonly [number, number, number] {
  const clean = hex.replace(/^#/, "");
  return [
    Number.parseInt(clean.slice(0, 2), 16),
    Number.parseInt(clean.slice(2, 4), 16),
    Number.parseInt(clean.slice(4, 6), 16),
  ];
}

function trueFg(hex: string): RoleStyle {
  const [r, g, b] = hexRgb(hex);
  return { open: `\x1b[38;2;${r};${g};${b}m`, close: FG_CLOSE };
}

function trueBg(hex: string): RoleStyle {
  const [r, g, b] = hexRgb(hex);
  return { open: `\x1b[48;2;${r};${g};${b}m`, close: BG_CLOSE };
}

export const BRAND_COLORS = {
  void: "#080D0B",
  panel: "#101B16",
  raised: "#192923",
  line: "#526E60",
  text: "#D8E9DF",
  muted: "#93B4A3",
  green: "#66F5A3",
  cyan: "#79DDF0",
  amber: "#FFD079",
  red: "#FF8D86",
  violet: "#C9A6FF",
  selection: "#244D39",
  ink: "#08130D",
} as const;

export const MONO_THEME: Theme = {
  name: "mono",
  colored: false,
  roles: allRoles({}),
};

export const ANSI_THEME: Theme = {
  name: "ansi",
  colored: true,
  roles: allRoles({
    foreground: ansiFg(97),
    secondary: ansiFg(37),
    brand: ansiFg(92),
    link: ansiFg(96),
    focus: ansiFg(92),
    warning: ansiFg(93),
    error: ansiFg(91),
    success: ansiFg(92),
    visited: ansiFg(95),
    border: ansiFg(37),
    onAccent: ansiFg(30),
  }),
};

export const BRAND_THEME: Theme = {
  name: "brand",
  colored: true,
  roles: allRoles({
    foreground: trueFg(BRAND_COLORS.text),
    secondary: trueFg(BRAND_COLORS.muted),
    brand: trueFg(BRAND_COLORS.green),
    link: trueFg(BRAND_COLORS.cyan),
    focus: trueFg(BRAND_COLORS.green),
    warning: trueFg(BRAND_COLORS.amber),
    error: trueFg(BRAND_COLORS.red),
    success: trueFg(BRAND_COLORS.green),
    visited: trueFg(BRAND_COLORS.violet),
    border: trueFg(BRAND_COLORS.line),
    surface: trueBg(BRAND_COLORS.panel),
    surfaceRaised: trueBg(BRAND_COLORS.raised),
    selected: trueBg(BRAND_COLORS.selection),
    canvas: trueBg(BRAND_COLORS.void),
    onAccent: trueFg(BRAND_COLORS.ink),
  }),
};

export function themeFor(name: ThemeName): Theme {
  if (name === "ansi") {
    return ANSI_THEME;
  }
  if (name === "brand") {
    return BRAND_THEME;
  }
  return MONO_THEME;
}

/** Resolve the active theme; NO_COLOR and TERM=dumb always force mono. */
export function resolveTheme(preference: ThemeName, env: NodeJS.ProcessEnv): Theme {
  if (preference === "mono" || "NO_COLOR" in env || env.TERM === "dumb") {
    return MONO_THEME;
  }
  return themeFor(preference);
}

export function paintRole(theme: Theme, role: ThemeRole, text: string): string {
  const style = theme.roles[role];
  return style.open.length === 0 ? text : `${style.open}${text}${style.close}`;
}

export function paintSurface(theme: Theme, text: string): string {
  return paintRole(theme, "surface", text);
}

function relativeLuminance(hex: string): number {
  const clean = hex.replace(/^#/, "");
  const channels = [0, 2, 4].map(
    (offset) => Number.parseInt(clean.slice(offset, offset + 2), 16) / 255,
  );
  const linear = channels.map((channel) =>
    channel <= 0.03928 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4,
  );
  return 0.2126 * (linear[0] ?? 0) + 0.7152 * (linear[1] ?? 0) + 0.0722 * (linear[2] ?? 0);
}

/** WCAG contrast ratio between two #RRGGBB colors. */
export function contrastRatio(foreground: string, background: string): number {
  const first = relativeLuminance(foreground);
  const second = relativeLuminance(background);
  const lighter = Math.max(first, second);
  const darker = Math.min(first, second);
  return (lighter + 0.05) / (darker + 0.05);
}
