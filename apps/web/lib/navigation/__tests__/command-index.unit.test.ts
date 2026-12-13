import { describe, expect, it } from "vitest";
import { COMMAND_INDEX, filterCommands } from "../command-index";

describe("command index", () => {
  it("exposes Command, Today, Tracking and Jobs for the owner, and no Desk or Pay destinations", () => {
    const labels = filterCommands("", "owner").map((c) => c.label);
    expect(labels).toEqual(expect.arrayContaining(["Command", "Today", "Tracking", "Jobs", "Workforce"]));
    expect(labels).not.toContain("Clients");
    expect(labels).not.toContain("Desk");
    expect(labels).not.toContain("Bills");
    const hrefs = filterCommands("", "owner").map((c) => c.href);
    expect(hrefs).not.toContain("/app/invoices");
    expect(hrefs).not.toContain("/app/estimates");
  });

  it("hides office destinations from techs", () => {
    const hrefs = filterCommands("", "tech").map((c) => c.href);
    expect(hrefs).toContain("/app/my-work");
    expect(hrefs).toContain("/app/day-review");
    expect(hrefs).not.toContain("/app/visits");
    expect(hrefs).not.toContain("/app/invoices");
    expect(hrefs).not.toContain("/app/timeline");
    expect(hrefs).not.toContain("/app/estimates");
    expect(hrefs).not.toContain("/app/expenses/new");
    expect(hrefs).not.toContain("/app/intake/new");
  });

  it("filters by label and keywords", () => {
    const hits = filterCommands("gps", "owner");
    expect(hits.some((c) => c.href === "/app/timeline")).toBe(true);
    expect(filterCommands("xyzzy", "owner")).toEqual([]);
  });

  it("does not list duplicate label+href pairs", () => {
    const keys = COMMAND_INDEX.map((c) => `${c.label}|${c.href}`);
    expect(new Set(keys).size).toBe(keys.length);
  });
});
