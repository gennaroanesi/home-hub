import { describe, expect, it } from "vitest";
import { appPathForIncomingUrl, appRouteForWebPath } from "./deep-link";

describe("web links → app screens", () => {
  it("opens the shared thing's screen", () => {
    expect(appRouteForWebPath("/finance/transactions?tx=t1")).toBe("/finance/transactions?tx=t1");
    expect(appRouteForWebPath("/finance/transactions?account=a,b&period=2026-10")).toBe("/finance/transactions?accountId=a&month=2026-10");
    expect(appRouteForWebPath("/inventory?item=i1&category=guns")).toBe("/more/inventory/i1");
    expect(appRouteForWebPath("/inventory?category=guns")).toBe("/more/inventory");
    expect(appRouteForWebPath("/documents?doc=d1")).toBe("/more/documents/d1");
    expect(appRouteForWebPath("/contacts?person=p1")).toBe("/more/contacts/p1");
    expect(appRouteForWebPath("/admin/people?person=p1")).toBe("/more/household?person=p1");
    expect(appRouteForWebPath("/admin/calendar-feeds")).toBe("/more/calendar-feeds");
    expect(appRouteForWebPath("/admin/settings")).toBe("/more/settings");
    expect(appRouteForWebPath("/admin/usage?days=30")).toBe("/more/usage?days=30");
    expect(appRouteForWebPath("/photos?album=a1&favorites=1")).toBe("/more/photos?album=a1&favorites=1");
    expect(appRouteForWebPath("/albums")).toBe("/more/photos?tab=albums");
    expect(appRouteForWebPath("/security")).toBe("/more/security");
    expect(appRouteForWebPath("/attachments?type=TRIP")).toBe("/more/attachments?type=TRIP");
    expect(appRouteForWebPath("/map?floor=f1&room=r2")).toBe("/more/map?floor=f1&room=r2");
    expect(appRouteForWebPath("/albums/a1")).toBe("/more/photos/album/a1");
    expect(appRouteForWebPath("/calendar?event=e1&view=day")).toBe("/calendar?event=e1");
    expect(appRouteForWebPath("/tasks?task=k1")).toBe("/more/tasks?task=k1");
    expect(appRouteForWebPath("/invoices?invoice=v1")).toBe("/more/invoices?invoice=v1");
    // The old address (before Invoices moved to Home) still opens it.
    expect(appRouteForWebPath("/finance/invoices?invoice=v1")).toBe("/more/invoices?invoice=v1");
    expect(appRouteForWebPath("/cameras?event=e1")).toBe("/more/cameras?event=e1");
    expect(appRouteForWebPath("/finance/scheduled?schedule=s1")).toBe("/finance/scheduled?schedule=s1");
    expect(appRouteForWebPath("/finance/scheduled?ledger=household&cat=Travel%2CBaby&type=EXPENSE")).toBe("/finance/scheduled?ledger=household&cat=Travel%2CBaby&type=EXPENSE");
    expect(appRouteForWebPath("/notes?note=n1")).toBe("/more/notes/n1");
    expect(appRouteForWebPath("/finance/transactions?schedule=s1")).toBe("/finance/transactions?schedule=s1");
    expect(appRouteForWebPath("/finance/investment-changes?show=all")).toBe("/finance/investment-changes");
    expect(appRouteForWebPath("/finance/scheduled")).toBe("/finance/scheduled");
    expect(appRouteForWebPath("/finance/groups?group=g1")).toBe("/finance/groups?id=g1");
    expect(appRouteForWebPath("/finance/accounts/a1")).toBe("/finance/account?id=a1");
    expect(appRouteForWebPath("/trips/t9")).toBe("/more/trips/t9");
    expect(appRouteForWebPath("/trips/new")).toBe("/more/trips");
    expect(appRouteForWebPath("/week?week=2026-11-30")).toBe("/week?week=2026-11-30");
    expect(appRouteForWebPath("/agent?c=c1")).toBe("/agent?c=c1");
    expect(appRouteForWebPath("/wardrobe/p1/looks")).toBe("/more/wardrobe?person=p1&tab=looks");
    expect(appRouteForWebPath("/wardrobe/p1/trips?trip=t2")).toBe("/more/wardrobe/trip/t2?personId=p1");
    expect(appRouteForWebPath("/checklists?open=c1")).toBe("/more/checklists/c1");
    expect(appRouteForWebPath("/wardrobe/gennaro?item=w1")).toBe("/more/wardrobe?item=w1&person=gennaro");
    expect(appRouteForWebPath("/finance/budget?period=2026-10")).toBe("/finance/budget");
    expect(appRouteForWebPath("/notes?q=wifi")).toBe("/more/notes");
    expect(appRouteForWebPath("/")).toBe("/");
    expect(appRouteForWebPath("/admin/faces")).toBeNull();
  });
  it("only takes over our own web links", () => {
    expect(appPathForIncomingUrl("https://home.cristinegennaro.com/tasks?task=k1")).toBe("/more/tasks?task=k1");
    expect(appPathForIncomingUrl("https://home.cristinegennaro.com/admin/faces")).toBe("/");
    expect(appPathForIncomingUrl("https://evil.example/tasks")).toBe("/");
    expect(appPathForIncomingUrl("/more/tasks")).toBe("/more/tasks");
    expect(appPathForIncomingUrl("homehub://more/tasks")).toBe("homehub://more/tasks");
  });
});
