import { describe, expect, jest, test } from "@jest/globals";
import {
  cancelEventName,
  manageSubscriptionsUrl,
  RevnixClient,
} from "./client.js";
import { memoryStorage } from "./storage.js";

function clientAnswering(config: unknown) {
  const impl = jest.fn<typeof fetch>(async (input) => {
    if (new URL(String(input)).pathname === "/v1/config") {
      if (config instanceof Error) throw config;
      return new Response(JSON.stringify(config), { status: 200 });
    }
    return new Response(JSON.stringify({ ok: true }), { status: 201 });
  });
  const client = new RevnixClient({
    apiKey: "rvx_pk_test_abc",
    baseUrl: "https://demo.convex.site",
    storage: memoryStorage(),
    customerId: "cust-cc",
    reportInstalls: false,
    fetch: impl,
  });
  return { client, impl };
}

describe("cancelReasons", () => {
  test("decodes the reasons, keeping placementKey only when set", async () => {
    const { client } = clientAnswering({
      revision: 3,
      cancelReasons: [
        { id: "too_expensive", label: "It costs too much", placementKey: "cancel_discount" },
        { id: "other", label: "Something else" },
      ],
    });
    expect(await client.cancelReasons()).toEqual([
      { id: "too_expensive", label: "It costs too much", placementKey: "cancel_discount" },
      { id: "other", label: "Something else" },
    ]);
  });

  test("an older server without the field gives an empty list", async () => {
    const { client } = clientAnswering({ revision: 1, implicitPlacements: [] });
    expect(await client.cancelReasons()).toEqual([]);
  });

  test("drops a bad id and an empty label", async () => {
    const { client } = clientAnswering({
      cancelReasons: [
        { id: "Too-Expensive", label: "Bad id" },
        { id: "x".repeat(33), label: "Too long" },
        { id: "ok\n", label: "Trailing newline" },
        { id: "blank", label: "   " },
        { id: "no_label" },
        "junk",
        { id: "ok", label: "Fine" },
        { id: "empty_key", label: "Empty key", placementKey: "" },
      ],
    });
    const reasons = await client.cancelReasons();
    expect(reasons).toEqual([
      { id: "ok", label: "Fine" },
      { id: "empty_key", label: "Empty key" },
    ]);
    expect(reasons[1]).not.toHaveProperty("placementKey");
    reasons.pop();
    expect(await client.cancelReasons()).toHaveLength(2);
  });

  test("a failed config read gives an empty list and one request is shared", async () => {
    const failing = clientAnswering(new Error("offline"));
    expect(await failing.client.cancelReasons()).toEqual([]);

    const { client, impl } = clientAnswering({ cancelReasons: [{ id: "a", label: "A" }] });
    await client.cancelReasons();
    await client.cancelReasons();
    const configCalls = impl.mock.calls.filter(
      ([input]) => new URL(String(input)).pathname === "/v1/config"
    );
    expect(configCalls).toHaveLength(1);
  });
});

test("cancelEventName", () => {
  expect(cancelEventName("started")).toBe("cancel_started");
  expect(cancelEventName("reason", "too_expensive")).toBe("cancel_reason_too_expensive");
  expect(cancelEventName("saved", "other")).toBe("cancel_saved_other");
  expect(cancelEventName("left", "other")).toBe("cancel_left_other");
});

test("manageSubscriptionsUrl", () => {
  expect(manageSubscriptionsUrl("ios")).toBe("https://apps.apple.com/account/subscriptions");
  expect(manageSubscriptionsUrl("android")).toBe(
    "https://play.google.com/store/account/subscriptions"
  );
  expect(manageSubscriptionsUrl("android", "com.example.app")).toBe(
    "https://play.google.com/store/account/subscriptions?package=com.example.app"
  );
  expect(manageSubscriptionsUrl("android", "com.example.app", "pro.monthly")).toBe(
    "https://play.google.com/store/account/subscriptions?package=com.example.app&sku=pro.monthly"
  );
  expect(manageSubscriptionsUrl("web")).toBeNull();
});
