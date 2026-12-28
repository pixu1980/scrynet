import { existsSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const siteDir = join(root, "site");
const html = readFileSync(join(siteDir, "index.html"), "utf8");
const css = readFileSync(join(siteDir, "styles.css"), "utf8");

function attrValues(source: string, name: string): string[] {
  const values: string[] = [];
  const pattern = new RegExp(`${name}="([^"]*)"`, "g");
  for (const match of source.matchAll(pattern)) {
    if (match[1] !== undefined) {
      values.push(match[1]);
    }
  }
  return values;
}

describe("ScryNet site", () => {
  it("uses no class attributes, inline styles, scripts or external runtime deps", () => {
    expect(html).not.toMatch(/\sclass\s*=/);
    expect(html).not.toMatch(/\sstyle\s*=/);
    expect(html).not.toMatch(/<script\b/i);
    expect(html).not.toMatch(/\son[a-z]+\s*=/i);
    expect(css).not.toMatch(/@import\b/i);
    expect(css).not.toMatch(/url\(\s*["']?https?:/i);
    for (const value of [...attrValues(html, "src"), ...attrValues(html, "href")]) {
      if (/^https?:/i.test(value) || value.startsWith("#") || value.startsWith("mailto:")) {
        continue;
      }
      const target = resolve(siteDir, value.split(/[?#]/)[0] ?? value);
      expect(existsSync(target), `missing local asset: ${value}`).toBe(true);
    }
    for (const href of attrValues(html, "href")) {
      expect(href.startsWith("javascript:"), href).toBe(false);
    }
  });

  it("contains the required identity, install, keys and privacy sections and links", () => {
    expect(html).toContain("ScryNet");
    expect(html).toContain("Browse beyond the pixels.");
    expect(html).toContain("Judgment day for bloated browsers.");
    expect(html).toContain('id="features"');
    expect(html).toContain('id="install"');
    expect(html).toContain("brew tap pixu1980/scrynet https://github.com/pixu1980/scrynet.git");
    expect(html).toContain("brew install scrynet");
    expect(html).toContain("github.com/pixu1980/scrynet/releases");
    expect(html).toContain('id="keys"');
    expect(html).toContain('id="privacy"');
    expect(html).toContain("PRIVACY.md");
    expect(html).toContain("SECURITY.md");
    expect(html).toContain("github.com/pixu1980/scrynet");
  });

  it("ships brand ASCII assets and tokens in site/assets", () => {
    for (const file of [
      "wide.txt",
      "compact.txt",
      "micro.txt",
      "sigil.txt",
      "tagline.txt",
      "tokens.json",
    ]) {
      expect(existsSync(join(siteDir, "assets", file)), file).toBe(true);
    }
    expect(readFileSync(join(siteDir, "assets", "tagline.txt"), "utf8").trim()).toBe(
      "Judgment day for bloated browsers.",
    );
  });
});
