import { spawn } from "node:child_process";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import type { ExtractorConfig } from "../config/config.js";
import { stripControlChars, stripControlCharsPreserveLayout } from "../sanitize.js";
import type { ExtractedPage, PageImage, PageLink } from "./readability.js";

export interface ExtractorPluginInput {
  readonly html: string;
  readonly url: string;
  readonly selectors: readonly string[];
  readonly mode: "reader" | "full";
}

export interface ExtractorPluginDeps {
  readonly importModule?: (specifier: string) => Promise<unknown>;
  readonly runCommand?: (
    command: string,
    args: readonly string[],
    stdin: string,
  ) => Promise<string>;
}

type ExtractorPluginFunction = (
  input: ExtractorPluginInput,
) => ExtractedPage | Promise<ExtractedPage>;

function normalizeExtractedPage(raw: unknown): ExtractedPage {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    throw new Error("Extractor plugin returned an invalid page object");
  }
  const value = raw as Record<string, unknown>;
  if (
    typeof value.title !== "string" ||
    typeof value.html !== "string" ||
    typeof value.text !== "string"
  ) {
    throw new Error("Extractor plugin must return title, html and text strings");
  }
  const links: PageLink[] = [];
  if (Array.isArray(value.links)) {
    for (const item of value.links) {
      if (
        typeof item === "object" &&
        item !== null &&
        typeof (item as Record<string, unknown>).index === "number" &&
        typeof (item as Record<string, unknown>).text === "string" &&
        typeof (item as Record<string, unknown>).url === "string"
      ) {
        const link = item as { index: number; text: string; url: string };
        links.push({
          index: link.index,
          text: stripControlChars(link.text),
          url: stripControlChars(link.url),
        });
      }
    }
  }
  const images: PageImage[] = [];
  if (Array.isArray(value.images)) {
    for (const item of value.images) {
      if (
        typeof item === "object" &&
        item !== null &&
        typeof (item as Record<string, unknown>).index === "number" &&
        typeof (item as Record<string, unknown>).alt === "string" &&
        typeof (item as Record<string, unknown>).url === "string"
      ) {
        const image = item as { index: number; alt: string; url: string };
        images.push({
          index: image.index,
          alt: stripControlChars(image.alt),
          url: stripControlChars(image.url),
        });
      }
    }
  }
  return {
    title: stripControlChars(value.title),
    html: stripControlCharsPreserveLayout(value.html),
    text: stripControlCharsPreserveLayout(value.text),
    links,
    images,
  };
}

function defaultRunCommand(
  command: string,
  args: readonly string[],
  stdin: string,
): Promise<string> {
  return new Promise((resolveCommand, reject) => {
    const child = spawn(command, [...args], { shell: false, stdio: ["pipe", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", (chunk: string) => {
      stdout += chunk;
    });
    child.stderr.on("data", (chunk: string) => {
      stderr += chunk;
    });
    child.once("error", (error) => reject(error));
    child.once("close", (code) => {
      if (code === 0) {
        resolveCommand(stdout);
      } else {
        reject(new Error(`Extractor command failed (${code ?? "signal"}): ${stderr.trim()}`));
      }
    });
    child.stdin.end(stdin);
  });
}

/** Run a configured custom extractor module or executable command. */
export async function runExtractorPlugin(
  extractor: ExtractorConfig,
  input: ExtractorPluginInput,
  deps: ExtractorPluginDeps = {},
): Promise<ExtractedPage> {
  if (extractor.module !== undefined) {
    const specifier = extractor.module.startsWith("file:")
      ? extractor.module
      : pathToFileURL(resolve(extractor.module)).href;
    const imported = await (deps.importModule ?? ((value: string) => import(value)))(specifier);
    const moduleValue =
      typeof imported === "object" && imported !== null
        ? (imported as Record<string, unknown>)
        : {};
    const candidate = moduleValue.default ?? moduleValue.extract;
    if (typeof candidate !== "function") {
      throw new Error("Extractor module must export a default function or extract()");
    }
    const result = await (candidate as ExtractorPluginFunction)(input);
    return normalizeExtractedPage(result);
  }
  if (extractor.command !== undefined) {
    const runner = deps.runCommand ?? defaultRunCommand;
    const output = await runner(extractor.command, extractor.args ?? [], JSON.stringify(input));
    let parsed: unknown;
    try {
      parsed = JSON.parse(output);
    } catch {
      throw new Error("Extractor command returned invalid JSON");
    }
    return normalizeExtractedPage(parsed);
  }
  throw new Error("Extractor requires module or command");
}
