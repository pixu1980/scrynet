import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  appendHistory,
  loadBookmarks,
  loadHistory,
  loadSession,
  saveBookmarks,
  saveHistory,
  saveSession,
  toggleBookmark,
} from "../src/state/state.js";

describe("history", () => {
  it("round-trips entries through the XDG state dir", () => {
    const env = { XDG_STATE_HOME: mkdtempSync(join(tmpdir(), "scrynet-state-")) };
    expect(loadHistory(env, "/home/u")).toEqual([]);
    const entries = appendHistory([], { url: "https://ex.com/", title: "Ex", visitedAt: 1 });
    saveHistory(entries, env, "/home/u");
    expect(loadHistory(env, "/home/u")).toEqual(entries);
  });

  it("caps history length and de-duplicates consecutive visits", () => {
    let entries = appendHistory([], { url: "https://a.ex/", title: "A", visitedAt: 1 });
    entries = appendHistory(entries, { url: "https://a.ex/", title: "A2", visitedAt: 2 });
    expect(entries).toHaveLength(1);
    expect(entries[0]?.title).toBe("A2");
    for (let i = 0; i < 5; i += 1) {
      entries = appendHistory(
        entries,
        { url: `https://b.ex/${i}`, title: `B${i}`, visitedAt: 10 + i },
        3,
      );
    }
    expect(entries).toHaveLength(3);
    expect(entries[2]?.url).toBe("https://b.ex/4");
  });

  it("returns an empty history for corrupt files", () => {
    const root = mkdtempSync(join(tmpdir(), "scrynet-state-"));
    mkdirSync(join(root, "scrynet"), { recursive: true });
    writeFileSync(join(root, "scrynet", "history.json"), "{oops");
    expect(loadHistory({ XDG_STATE_HOME: root }, "/home/u")).toEqual([]);
  });
});

describe("bookmarks", () => {
  it("toggles bookmarks on and off by URL", () => {
    const entry = { url: "https://ex.com/", title: "Ex" };
    const added = toggleBookmark([], entry);
    expect(added).toEqual([entry]);
    expect(toggleBookmark(added, { url: "https://ex.com/", title: "Other" })).toEqual([]);
  });

  it("round-trips bookmarks", () => {
    const env = { XDG_STATE_HOME: mkdtempSync(join(tmpdir(), "scrynet-state-")) };
    const bookmarks = [{ url: "https://ex.com/", title: "Ex" }];
    saveBookmarks(bookmarks, env, "/home/u");
    expect(loadBookmarks(env, "/home/u")).toEqual(bookmarks);
  });
});

describe("session", () => {
  it("round-trips full tab records", () => {
    const env = { XDG_STATE_HOME: mkdtempSync(join(tmpdir(), "scrynet-session-state-")) };
    const session = {
      tabs: [
        {
          url: "https://ex.com/a",
          title: "A",
          history: ["https://ex.com/1", "https://ex.com/a"],
          historyIndex: 1,
          scroll: 12,
        },
        {
          url: "https://ex.com/b",
          title: "B",
          history: ["https://ex.com/b"],
          historyIndex: 0,
          scroll: 0,
        },
      ],
      active: 1,
    };
    saveSession(session, env, "/home/u");
    expect(loadSession(env, "/home/u")).toEqual(session);
  });

  it("migrates legacy string-only sessions", () => {
    const env = { XDG_STATE_HOME: mkdtempSync(join(tmpdir(), "scrynet-session-legacy-")) };
    mkdirSync(join(env.XDG_STATE_HOME, "scrynet"), { recursive: true });
    writeFileSync(
      join(env.XDG_STATE_HOME, "scrynet", "session.json"),
      JSON.stringify({ tabs: ["https://ex.com/a"], active: 0 }),
    );
    const session = loadSession(env, "/home/u");
    expect(session.tabs).toEqual([
      {
        url: "https://ex.com/a",
        title: "",
        history: ["https://ex.com/a"],
        historyIndex: 0,
        scroll: 0,
      },
    ]);
  });
});
