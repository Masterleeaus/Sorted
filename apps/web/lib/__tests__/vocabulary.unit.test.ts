import { describe, expect, it } from "vitest";
import { UI } from "../vocabulary";
import { getBottomNavItems, getNavSections } from "@/components/AppShell";
import { MONEY_HUB_LINKS, PEOPLE_HUB_LINKS, WORK_HUB_LINKS } from "@/lib/navigation/hubs";
import { filterCommands } from "@/lib/navigation/command-index";

describe("human nouns", () => {
  it("locks the six words the shop uses", () => {
    expect(UI.person).toBe("Person");
    expect(UI.people).toBe("People");
    expect(UI.house).toBe("House");
    expect(UI.houses).toBe("Houses");
    expect(UI.job).toBe("Job");
    expect(UI.jobs).toBe("Jobs");
    expect(UI.today).toBe("Today");
    expect(UI.quote).toBe("Quote");
    expect(UI.quotes).toBe("Quotes");
    expect(UI.bill).toBe("Bill");
    expect(UI.bills).toBe("Bills");
    expect(UI.desk).toBe("Desk");
  });
});

describe("nav speaks those nouns", () => {
  // Sorted Field is the field product. Desk (Supercharged) and Pay destinations
  // such as Quotes and Bills live in their own apps and stay out of this nav.
  it("labels the office home Command and the field home Today", () => {
    const owner = getNavSections("owner")[0].items[0];
    expect(owner).toMatchObject({ href: "/app", label: "Command" });

    const admin = getNavSections("admin")[0].items[0];
    expect(admin).toMatchObject({ href: "/app", label: "Command" });

    const tech = getNavSections("tech")[0].items[0];
    expect(tech).toMatchObject({ href: "/app/my-work", label: UI.today });
  });

  it("calls jobs Jobs and keeps Desk, Quotes and Bills out of Field navigation", () => {
    const items = getNavSections("admin").flatMap((s) => s.items);
    expect(items.find((i) => i.href === "/app/jobs")?.label).toBe(UI.jobs);
    expect(items.find((i) => i.href === "/app/properties")?.label).toBe("Sites");
    const labels = items.map((i) => i.label);
    expect(labels).not.toContain(UI.desk);
    expect(labels).not.toContain(UI.quotes);
    expect(labels).not.toContain(UI.bills);
  });

  it("gives the owner phone tabs Command / Jobs / Schedule / Workforce", () => {
    expect(getBottomNavItems("owner").map((i) => i.label)).toEqual(["Command", UI.jobs, "Schedule", "Workforce"]);
    expect(getBottomNavItems("owner").map((i) => i.href)).toEqual([
      "/app",
      "/app/jobs",
      "/app/schedule",
      "/app/workforce",
    ]);
  });

  it("gives the admin the same phone tabs as the owner", () => {
    expect(getBottomNavItems("admin").map((i) => i.label)).toEqual(getBottomNavItems("owner").map((i) => i.label));
  });

  it("gives the tech Today and Day Review — no Visits tab", () => {
    expect(getBottomNavItems("tech").map((i) => i.label)).toEqual([UI.today, "Day Review"]);
    expect(getBottomNavItems("tech").map((i) => i.href)).not.toContain("/app/visits");
    expect(getNavSections("tech")[0].items.map((i) => i.href)).not.toContain("/app/visits");
  });
});

describe("hubs and command palette", () => {
  it("chips say Jobs, Quotes, Bills, Houses — never Projects or My Day", () => {
    expect(WORK_HUB_LINKS.find((l) => l.href === "/app/jobs")?.label).toBe(UI.jobs);
    expect(WORK_HUB_LINKS.find((l) => l.href === "/app/estimates")?.label).toBe(UI.quotes);
    expect(MONEY_HUB_LINKS.find((l) => l.href === "/app/invoices")?.label).toBe(UI.bills);
    expect(PEOPLE_HUB_LINKS.find((l) => l.href === "/app/properties")?.label).toBe(UI.houses);

    const labels = [...WORK_HUB_LINKS, ...PEOPLE_HUB_LINKS, ...MONEY_HUB_LINKS].map((l) => l.label);
    expect(labels).toContain(UI.people);
    expect(labels).not.toContain("Clients");
    expect(labels).not.toContain("Work Orders");
    expect(labels).not.toContain("Visits");
    expect(labels).not.toContain("Projects");
    expect(labels).not.toContain("My Day");
    expect(labels).not.toContain("Overview");
  });

  it("command index finds Command, Today, Jobs and Tracking, never old office words", () => {
    const labels = filterCommands("", "owner").map((c) => c.label);
    expect(labels).toEqual(expect.arrayContaining(["Command", UI.today, UI.jobs, "Tracking"]));
    expect(labels).not.toContain("Clients");
    expect(labels).not.toContain("My Day");
    expect(labels).not.toContain("Projects");
    expect(labels).not.toContain("Overview");
    expect(labels).not.toContain(UI.desk);
  });
});
