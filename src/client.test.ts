import { afterEach, describe, expect, jest, test } from "@jest/globals";
import { createHash, generateKeyPairSync, sign } from "node:crypto";
import { RevnixClient } from "./client.js";
import { PurchaseBlockedError, RevnixError } from "./errors.js";
import { purchaseInputFromIap } from "./iap.js";
import { memoryStorage } from "./storage.js";
import type { RevnixStorage } from "./types.js";

// readYourWritesDelaysMs: [] keeps the pre-M9 suites byte-identical (no
// post-purchase entitlement poll); the M9 describe below opts back in.
const SIGNER = generateKeyPairSync("ec", { namedCurve: "prime256v1" });

const CONFIG = {
  apiKey: "rvx_test_abc",
  baseUrl: "https://demo.convex.site/",
  readYourWritesDelaysMs: [] as number[],
  entitlementSigningKeys: [
    SIGNER.publicKey.export({ type: "spki", format: "der" }).toString("base64"),
  ],
};

const sha256Hex = (text: string) =>
  createHash("sha256").update(text).digest("hex");

function signedResponse(
  body: unknown,
  customerId: string,
  init: { status?: number; etag?: string; empty?: boolean } = {}
): Response {
  const text = JSON.stringify(body);
  const signedAt = String(Date.now());
  const message = `${signedAt}.${sha256Hex(CONFIG.apiKey)}.${sha256Hex(customerId)}.${text}`;
  return new Response(init.empty ? null : text, {
    status: init.status ?? 200,
    headers: {
      "Revnix-Signed-At": signedAt,
      "Revnix-Signature": sign("sha256", Buffer.from(message), SIGNER.privateKey).toString("base64"),
      ...(init.etag ? { ETag: init.etag } : {}),
    },
  });
}

type FetchMock = jest.Mock<typeof fetch>;

function mockFetch(
  ...responses: Array<{ status?: number; body: unknown; signedFor?: string }>
): FetchMock {
  const fn = jest.fn<typeof fetch>();
  for (const r of responses) {
    fn.mockResolvedValueOnce(
      r.signedFor !== undefined
        ? signedResponse(r.body, r.signedFor)
        : new Response(JSON.stringify(r.body), { status: r.status ?? 200 })
    );
  }
  return fn;
}

function lastCall(fetchImpl: FetchMock) {
  const calls = fetchImpl.mock.calls;
  const [url, init] = calls[calls.length - 1] as [string, RequestInit];
  return {
    url,
    method: init.method,
    headers: init.headers as Record<string, string>,
    body: init.body ? JSON.parse(init.body as string) : undefined,
  };
}

describe("customer id lifecycle", () => {
  test("generates and persists an anonymous id on first launch", async () => {
    const storage = memoryStorage();
    const client = new RevnixClient({
      ...CONFIG,
      storage,
      reportInstalls: false,
    });
    const id = await client.getCustomerId();
    expect(id).toMatch(/^rvx_anon_[0-9a-f]{32}$/);

    // A second client over the same storage resumes the same customer.
    const again = new RevnixClient({
      ...CONFIG,
      storage,
      reportInstalls: false,
    });
    expect(await again.getCustomerId()).toBe(id);
  });

  test("reports an install once when a fresh anonymous id is generated", async () => {
    const storage = memoryStorage();
    const fetchImpl = mockFetch({
      status: 201,
      body: { eventId: "evt1", seq: 1, duplicate: false },
    });
    const client = new RevnixClient({ ...CONFIG, storage, fetch: fetchImpl });
    const id = await client.getCustomerId();
    // The report is fire-and-forget — let the microtask queue drain.
    await new Promise((r) => setTimeout(r, 0));

    expect(fetchImpl).toHaveBeenCalledTimes(1);
    const call = lastCall(fetchImpl);
    expect(call.url).toBe("https://demo.convex.site/v1/installs");
    expect(call.body).toMatchObject({ customerId: id });

    // Resuming the stored id is not a new install.
    const again = new RevnixClient({ ...CONFIG, storage, fetch: fetchImpl });
    await again.getCustomerId();
    await new Promise((r) => setTimeout(r, 0));
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  test("a failed install report never surfaces", async () => {
    const fetchImpl = jest.fn<typeof fetch>();
    fetchImpl.mockRejectedValueOnce(new Error("offline"));
    const client = new RevnixClient({
      ...CONFIG,
      storage: memoryStorage(),
      fetch: fetchImpl,
    });
    const id = await client.getCustomerId();
    await new Promise((r) => setTimeout(r, 0));
    expect(id).toMatch(/^rvx_anon_/);
  });

  test("identify merges the anonymous customer and adopts the canonical id", async () => {
    const fetchImpl = mockFetch({
      body: { canonicalId: "user_42", merged: true },
    });
    const client = new RevnixClient({
      ...CONFIG,
      fetch: fetchImpl,
      reportInstalls: false,
    });
    const anonId = await client.getCustomerId();

    const result = await client.identify("user_42");
    expect(result).toEqual({ canonicalId: "user_42", merged: true });
    expect(await client.getCustomerId()).toBe("user_42");

    const call = lastCall(fetchImpl);
    expect(call.url).toBe("https://demo.convex.site/v1/identify");
    expect(call.headers.Authorization).toBe("Bearer rvx_test_abc");
    expect(call.body).toEqual({ previousId: anonId, newId: "user_42" });
  });

  test("getIdentity refuses a publishable key locally, before any network call", async () => {
    // REV-259: the server has 403'd publishable keys on the identity read
    // since REV-184 (the response is an identity graph). identify()/alias()
    // already failed fast on the device; getIdentity() went to the network
    // and surfaced a bare 403 instead.
    const fetchImpl = mockFetch();
    const client = new RevnixClient({
      ...CONFIG,
      apiKey: "rvx_pk_test_abc",
      storage: memoryStorage(),
      fetch: fetchImpl,
      reportInstalls: false,
    });
    await expect(client.getIdentity()).rejects.toThrow(
      /getIdentity\(\) requires a secret key/
    );
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  test("getIdentity with a secret key reads GET /v1/customers/{id}/identity", async () => {
    const fetchImpl = mockFetch({
      body: { canonicalId: "user_42", isAlias: true, anonymous: false },
    });
    const client = new RevnixClient({
      ...CONFIG,
      apiKey: "rvx_sk_test_abc",
      storage: memoryStorage(),
      fetch: fetchImpl,
      reportInstalls: false,
    });
    const id = await client.getCustomerId();
    const identity = await client.getIdentity();
    expect(identity.canonicalId).toBe("user_42");
    const call = lastCall(fetchImpl);
    expect(call.method).toBe("GET");
    expect(call.url).toBe(
      `https://demo.convex.site/v1/customers/${encodeURIComponent(id)}/identity`
    );
  });

  test("identify is a no-op when already that customer; logout starts fresh", async () => {
    const fetchImpl = mockFetch();
    const client = new RevnixClient({
      ...CONFIG,
      fetch: fetchImpl,
      customerId: "user_42",
    });

    const result = await client.identify("user_42");
    expect(result).toEqual({ canonicalId: "user_42", merged: false });
    expect(fetchImpl).not.toHaveBeenCalled();

    const fresh = await client.logout();
    expect(fresh).toMatch(/^rvx_anon_/);
    expect(await client.getCustomerId()).toBe(fresh);
  });
});

describe("registerPurchase", () => {
  test("posts the purchase as the current customer and follows its canonical id", async () => {
    // REV-162: `customerId` is the id THIS caller should use — it differs
    // from the one sent only when identity resolution merged that id away.
    // It is no longer "whoever owns the token", which is what made following
    // it dangerous: a refused claim used to return the rightful owner here.
    const fetchImpl = mockFetch({
      status: 201,
      body: {
        eventId: "evt1",
        seq: 7,
        duplicate: false,
        customerId: "owner_1",
        transferred: true,
      },
    });
    const client = new RevnixClient({
      ...CONFIG,
      fetch: fetchImpl,
      customerId: "user_9",
    });

    const result = await client.registerPurchase({
      source: "apple",
      token: "otx-1",
      productId: "pro.monthly",
      transactionId: "tx-1",
      occurredAt: 1000,
    });
    expect(result.seq).toBe(7);

    const call = lastCall(fetchImpl);
    expect(call.url).toBe("https://demo.convex.site/v1/purchases");
    expect(call.body).toMatchObject({
      customerId: "user_9",
      source: "apple",
      token: "otx-1",
      transactionId: "tx-1",
    });
    // user_9 was merged into owner_1 — the SDK follows its own canonical id.
    expect(await client.getCustomerId()).toBe("owner_1");

    // A refused claim keeps the caller where it was. The server now returns
    // the caller's own id with `tokenOwner` naming the holder separately, so
    // there is nothing here for the SDK to adopt — this is the case that used
    // to move the device onto the other customer and unlock their
    // subscription on the next entitlements read.
    const refusedFetch = mockFetch({
      status: 201,
      body: {
        eventId: "evt2",
        seq: 8,
        duplicate: false,
        customerId: "user_9",
        ownedByOtherCustomer: true,
        tokenOwner: "victim_1",
        transferred: false,
        refused: "unverified-claim",
      },
    });
    const denied = new RevnixClient({
      ...CONFIG,
      fetch: refusedFetch,
      customerId: "user_9",
    });
    const refusedResult = await denied.registerPurchase({
      source: "apple",
      token: "otx-victim",
      productId: "pro.monthly",
      transactionId: "tx-2",
    });
    expect(refusedResult.refused).toBe("unverified-claim");
    expect(await denied.getCustomerId()).toBe("user_9");
    // And no read-your-writes poll ran against a stream that is not ours.
    expect(refusedFetch.mock.calls).toHaveLength(1);
  });

  test("409 surfaces as PurchaseBlockedError, other failures as RevnixError", async () => {
    const fetchImpl = mockFetch(
      { status: 409, body: { error: "purchase token belongs to another customer" } },
      { status: 401, body: { error: "Unknown or revoked API key" } }
    );
    const client = new RevnixClient({
      ...CONFIG,
      fetch: fetchImpl,
      customerId: "user_9",
    });

    const input = {
      source: "apple" as const,
      token: "otx-1",
      productId: "pro.monthly",
      transactionId: "tx-1",
    };
    await expect(client.registerPurchase(input)).rejects.toThrow(
      PurchaseBlockedError
    );
    await expect(client.getEntitlements()).rejects.toThrow(RevnixError);
  });
});

describe("reads", () => {
  test("entitlements + isEntitled use the current customer id, url-encoded", async () => {
    const body = {
      customerId: "user 9",
      cursor: 3,
      entitlements: [
        { entitlementId: "pro", isActive: true, sources: [] },
        { entitlementId: "extra", isActive: false, sources: [] },
      ],
    };
    const fetchImpl = mockFetch(
      { body, signedFor: "user 9" },
      { body, signedFor: "user 9" }
    );
    const client = new RevnixClient({
      ...CONFIG,
      fetch: fetchImpl,
      customerId: "user 9",
    });

    const ents = await client.getEntitlements();
    expect(ents.cursor).toBe(3);
    expect(lastCall(fetchImpl).url).toBe(
      "https://demo.convex.site/v1/customers/user%209/entitlements"
    );
    expect(await client.isEntitled("pro")).toBe(true);
  });

  describe("entitlements ETag", () => {
    const body = {
      customerId: "u1",
      cursor: 1,
      entitlements: [{ entitlementId: "pro", isActive: true, sources: [] }],
    };
    const ETAG = '"0123456789abcdef0123456789abcdef"';
    const notModified = (init: { bad?: boolean; bare?: boolean } = {}) => {
      const res = signedResponse(init.bad ? { other: 1 } : body, "u1", {
        status: 304,
        etag: ETAG,
        empty: true,
      });
      return init.bare
        ? new Response(null, { status: 304, headers: { ETag: ETAG } })
        : res;
    };
    const make = (fetchImpl: FetchMock, storage = memoryStorage()) =>
      new RevnixClient({
        ...CONFIG,
        storage,
        fetch: fetchImpl,
        customerId: "u1",
        entitlementsTtlMs: 0,
        reportInstalls: false,
      });
    const ifNoneMatch = (fetchImpl: FetchMock, n: number) =>
      (fetchImpl.mock.calls[n]?.[1]?.headers as Record<string, string>)[
        "If-None-Match"
      ];

    test("a stored ETag is sent as If-None-Match on the next fetch", async () => {
      const fetchImpl = jest
        .fn<typeof fetch>()
        .mockResolvedValueOnce(signedResponse(body, "u1", { etag: ETAG }))
        .mockResolvedValueOnce(notModified());
      const client = make(fetchImpl);
      await client.getEntitlements();
      expect(ifNoneMatch(fetchImpl, 0)).toBeUndefined();
      await client.getEntitlements();
      expect(ifNoneMatch(fetchImpl, 1)).toBe(ETAG);
    });

    test("a 304 with a valid fresh signature serves the stored body as fresh", async () => {
      const storage = memoryStorage();
      const fresh = notModified();
      const fetchImpl = jest
        .fn<typeof fetch>()
        .mockResolvedValueOnce(signedResponse(body, "u1", { etag: ETAG }))
        .mockResolvedValueOnce(fresh)
        .mockResolvedValueOnce(notModified());
      const client = make(fetchImpl, storage);
      const first = await client.getEntitlements();
      await new Promise((resolve) => setTimeout(resolve, 5));
      const second = await client.getEntitlements();
      expect(second.stale).toBe(false);
      expect(second.entitlements[0]?.entitlementId).toBe("pro");
      expect(second.fetchedAt).toBeGreaterThan(first.fetchedAt ?? 0);
      const record = JSON.parse(
        (await storage.getItem("revnix.entitlements")) ?? "{}"
      ).u1;
      expect(record.signedAt).toBe(fresh.headers.get("Revnix-Signed-At"));
      expect(record.signature).toBe(fresh.headers.get("Revnix-Signature"));
      expect(record.etag).toBe(ETAG);
      await client.getEntitlements();
      expect(ifNoneMatch(fetchImpl, 2)).toBe(ETAG);
    });

    test.each([
      ["bad signature", { bad: true }],
      ["missing signature", { bare: true }],
    ])("a 304 with a %s fails like a badly signed 200 and drops the etag", async (_n, init) => {
      const fetchImpl = jest
        .fn<typeof fetch>()
        .mockResolvedValueOnce(signedResponse(body, "u1", { etag: ETAG }))
        .mockResolvedValueOnce(notModified(init))
        .mockResolvedValueOnce(signedResponse(body, "u1", { etag: ETAG }));
      const client = make(fetchImpl);
      await client.getEntitlements();
      const second = await client.getEntitlements();
      expect(second.stale).toBe(true);
      const third = await client.getEntitlements();
      expect(ifNoneMatch(fetchImpl, 2)).toBeUndefined();
      expect(third.stale).toBe(false);
    });

    test.each(["abc", '"ABCDEF"', '"0123456789abcdef"'])(
      "a malformed ETag %j is not stored",
      async (bad) => {
        const fetchImpl = jest
          .fn<typeof fetch>()
          .mockResolvedValueOnce(signedResponse(body, "u1", { etag: bad }))
          .mockResolvedValueOnce(signedResponse(body, "u1"));
        const client = make(fetchImpl);
        await client.getEntitlements();
        await client.getEntitlements();
        expect(ifNoneMatch(fetchImpl, 1)).toBeUndefined();
      }
    );

    test("a weak W/ ETag is stored and sent back as received", async () => {
      const WEAK = `W/${ETAG}`;
      const fetchImpl = jest
        .fn<typeof fetch>()
        .mockResolvedValueOnce(signedResponse(body, "u1", { etag: WEAK }))
        .mockResolvedValueOnce(notModified());
      const client = make(fetchImpl);
      await client.getEntitlements();
      await client.getEntitlements();
      expect(ifNoneMatch(fetchImpl, 1)).toBe(WEAK);
    });

    test("a later 200 with a new ETag replaces the stored tag", async () => {
      const NEXT = '"fedcba9876543210fedcba9876543210"';
      const fetchImpl = jest
        .fn<typeof fetch>()
        .mockResolvedValueOnce(signedResponse(body, "u1", { etag: ETAG }))
        .mockResolvedValueOnce(signedResponse(body, "u1", { etag: NEXT }))
        .mockResolvedValueOnce(signedResponse(body, "u1", { etag: NEXT }));
      const client = make(fetchImpl);
      await client.getEntitlements();
      await client.getEntitlements();
      expect(ifNoneMatch(fetchImpl, 1)).toBe(ETAG);
      await client.getEntitlements();
      expect(ifNoneMatch(fetchImpl, 2)).toBe(NEXT);
    });

    test("a tampered stored body sends no If-None-Match and a 200 repairs it", async () => {
      const storage = memoryStorage();
      const fetchImpl = jest
        .fn<typeof fetch>()
        .mockResolvedValueOnce(signedResponse(body, "u1", { etag: ETAG }))
        .mockResolvedValueOnce(signedResponse(body, "u1", { etag: ETAG }))
        .mockResolvedValueOnce(notModified());
      const client = make(fetchImpl, storage);
      await client.getEntitlements();
      const map = JSON.parse((await storage.getItem("revnix.entitlements")) ?? "{}");
      map.u1.body = map.u1.body.replace("pro", "max");
      await storage.setItem("revnix.entitlements", JSON.stringify(map));
      await client.getEntitlements();
      expect(ifNoneMatch(fetchImpl, 1)).toBeUndefined();
      const repaired = await client.getEntitlements();
      expect(ifNoneMatch(fetchImpl, 2)).toBe(ETAG);
      expect(repaired.stale).toBe(false);
    });

    test("a 304 on a request without If-None-Match still throws", async () => {
      const fetchImpl = jest
        .fn<typeof fetch>()
        .mockResolvedValueOnce(new Response(null, { status: 304 }));
      const client = make(fetchImpl);
      await expect(
        client.resolvePlacement("paywall_main")
      ).rejects.toMatchObject({ status: 304 });
    });

    test("a stored record without an etag sends no If-None-Match", async () => {
      const fetchImpl = jest
        .fn<typeof fetch>()
        .mockResolvedValueOnce(signedResponse(body, "u1"))
        .mockResolvedValueOnce(signedResponse(body, "u1"));
      const client = make(fetchImpl);
      await client.getEntitlements();
      await client.getEntitlements();
      expect(ifNoneMatch(fetchImpl, 1)).toBeUndefined();
    });
  });

  test("resolvePlacement hits the placements endpoint", async () => {
    const fetchImpl = mockFetch({
      body: { status: "ok", placementKey: "paywall_main", revision: 2, offering: null },
    });
    const client = new RevnixClient({
      ...CONFIG,
      fetch: fetchImpl,
      customerId: "user_42",
      reportInstalls: false,
    });
    const res = await client.resolvePlacement("paywall_main");
    expect(res.revision).toBe(2);
    // REV-219: the customer id rides along so experiments can assign.
    expect(lastCall(fetchImpl).url).toBe(
      "https://demo.convex.site/v1/placements/paywall_main/offering?customer=user_42"
    );
  });
});

describe("purchaseInputFromIap", () => {
  test("apple: original transaction id is the token, falls back to transactionId", () => {
    expect(
      purchaseInputFromIap(
        {
          productId: "pro.monthly",
          transactionId: "2000000123",
          transactionDate: 1720000000000,
          originalTransactionIdentifierIOS: "1000000456",
        },
        "apple"
      )
    ).toMatchObject({ source: "apple", token: "1000000456", transactionId: "2000000123" });

    expect(
      purchaseInputFromIap(
        { productId: "pro.monthly", transactionId: "2000000123" },
        "apple"
      ).token
    ).toBe("2000000123");
  });

  test("google: purchaseToken doubles as transactionId (RTDN reports the token)", () => {
    const input = purchaseInputFromIap(
      {
        productId: "pro.monthly",
        transactionId: "GPA.1234-5678",
        purchaseToken: "g-token-1",
      },
      "google"
    );
    expect(input).toMatchObject({
      source: "google",
      token: "g-token-1",
      transactionId: "g-token-1",
    });
  });

  test("missing identifiers throw", () => {
    expect(() =>
      purchaseInputFromIap({ productId: "p" }, "apple")
    ).toThrow(/transactionId/);
    expect(() =>
      purchaseInputFromIap({ productId: "p", transactionId: "t" }, "google")
    ).toThrow(/purchaseToken/);
  });

  // REV-200 (M25): when a JWS is present its payload names the true
  // originalTransactionId — the token must come from there, or a renewal
  // with a missing original id mints a purchaseKey the webhook never
  // produces (double count) AND fails the server's proof match.
  test("apple: the JWS payload's originalTransactionId wins the token", () => {
    const payload = {
      originalTransactionId: "1000000456",
      transactionId: "2000000999",
    };
    const b64url = Buffer.from(JSON.stringify(payload))
      .toString("base64")
      .replace(/\+/g, "-")
      .replace(/\//g, "_")
      .replace(/=+$/, "");
    const jws = `eyJhbGciOiJFUzI1NiJ9.${b64url}.c2ln`;

    const input = purchaseInputFromIap(
      {
        productId: "pro.monthly",
        transactionId: "2000000999", // a renewal; original id NOT provided
        jwsRepresentation: jws,
      },
      "apple"
    );
    expect(input.token).toBe("1000000456"); // old code: "2000000999"
    expect(input.signedTransactionInfo).toBe(jws);
  });
});

describe("async storage adapters", () => {
  test("works with a promise-based storage (AsyncStorage-style)", async () => {
    const map = new Map<string, string>();
    const storage: RevnixStorage = {
      getItem: async (k) => map.get(k) ?? null,
      setItem: async (k, v) => {
        map.set(k, v);
      },
    };
    const client = new RevnixClient({ ...CONFIG, storage, reportInstalls: false });
    const id = await client.getCustomerId();
    expect(map.get("revnix.customerId")).toBe(id);
  });
});

describe("customer attributes (REV-033 v2)", () => {
  test("setAttributes posts to the customer's attributes endpoint", async () => {
    const fetchImpl = mockFetch({
      status: 200,
      body: { customerId: "c1", attributes: [] },
    });
    const client = new RevnixClient({
      ...CONFIG,
      fetch: fetchImpl,
      reportInstalls: false,
    });
    const id = await client.getCustomerId();

    await client.setAttributes({ country: "US", sessions: 9, stale: null });

    const call = lastCall(fetchImpl);
    expect(call.url).toBe(
      `https://demo.convex.site/v1/customers/${encodeURIComponent(id)}/attributes`
    );
    expect(call.method).toBe("POST");
    expect(call.body).toEqual({
      attributes: { country: "US", sessions: 9, stale: null },
    });
  });

  test("a refused attribute write throws — targeting must not fail silently", async () => {
    // The server refuses reserved keys and device-overwrites of server-set
    // values. Unlike the telemetry beacons these are not fire-and-forget:
    // swallowing the error would leave an audience quietly matching nobody.
    const fetchImpl = mockFetch({
      status: 400,
      body: { error: 'Attribute "email" is reserved' },
    });
    const client = new RevnixClient({
      ...CONFIG,
      fetch: fetchImpl,
      reportInstalls: false,
    });
    await expect(
      client.setAttributes({ email: "a@b.c" })
    ).rejects.toThrow();
  });
});

describe("paywall view reporting", () => {
  test("logPaywallShown posts one view with a fresh viewId per call", async () => {
    const fetchImpl = mockFetch(
      { status: 201, body: { eventId: "evt1", seq: 1, duplicate: false } },
      { status: 201, body: { eventId: "evt2", seq: 2, duplicate: false } }
    );
    const client = new RevnixClient({
      ...CONFIG,
      fetch: fetchImpl,
      reportInstalls: false,
    });
    const id = await client.getCustomerId();

    client.logPaywallShown({ placementKey: "onboarding", paywallId: "pw_1" });
    client.logPaywallShown({ placementKey: "onboarding", paywallId: "pw_1" });
    await new Promise((r) => setTimeout(r, 0));

    expect(fetchImpl).toHaveBeenCalledTimes(2);
    const call = lastCall(fetchImpl);
    expect(call.url).toBe("https://demo.convex.site/v1/paywalls/viewed");
    expect(call.method).toBe("POST");
    expect(call.body).toMatchObject({
      customerId: id,
      placementKey: "onboarding",
      paywallId: "pw_1",
    });
    expect(call.body.viewId).toMatch(/^rvx_view_[0-9a-f]{32}$/);

    // Two displays → two distinct viewIds (each is a genuine view).
    const first = fetchImpl.mock.calls[0] as unknown as [string, RequestInit];
    const firstBody = JSON.parse(first[1].body as string) as { viewId: string };
    expect(firstBody.viewId).not.toBe(call.body.viewId);
  });

  test("productsShown rides on the view when given; an empty list is omitted", async () => {
    const fetchImpl = mockFetch({ body: { ok: true } }, { body: { ok: true } });
    const client = new RevnixClient({
      ...CONFIG,
      fetch: fetchImpl,
      reportInstalls: false,
    });
    await client.getCustomerId();

    const productsShown = [
      { productId: "pro.monthly", priceLabel: "$9.99", amountMinor: 999, currency: "USD" },
    ];
    client.logPaywallShown({ placementKey: "onboarding", productsShown });
    await new Promise((r) => setTimeout(r, 0));
    expect(lastCall(fetchImpl).body.productsShown).toEqual(productsShown);

    client.logPaywallShown({ placementKey: "onboarding", productsShown: [] });
    await new Promise((r) => setTimeout(r, 0));
    expect("productsShown" in lastCall(fetchImpl).body).toBe(false);
  });

  test("productsShown is trimmed to the server's caps before sending", async () => {
    const fetchImpl = mockFetch({ body: { ok: true } });
    const client = new RevnixClient({
      ...CONFIG,
      fetch: fetchImpl,
      reportInstalls: false,
    });
    await client.getCustomerId();

    client.logPaywallShown({
      productsShown: Array.from({ length: 25 }, (_, i) => ({
        productId: `p${i}`,
        priceLabel: "x".repeat(80),
      })),
    });
    await new Promise((r) => setTimeout(r, 0));
    const sent = lastCall(fetchImpl).body.productsShown as Array<{ priceLabel: string }>;
    expect(sent).toHaveLength(20);
    expect(sent[0]?.priceLabel).toHaveLength(64);
  });

  test("a failed view report never surfaces", async () => {
    const fetchImpl = jest.fn<typeof fetch>();
    fetchImpl.mockRejectedValueOnce(new Error("offline"));
    const client = new RevnixClient({
      ...CONFIG,
      fetch: fetchImpl,
      reportInstalls: false,
    });
    await client.getCustomerId();
    client.logPaywallShown();
    await new Promise((r) => setTimeout(r, 0));
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  test("a preview display sends nothing — shown, closed, or an interaction", async () => {
    const fetchImpl = jest.fn<typeof fetch>();
    const client = new RevnixClient({
      ...CONFIG,
      fetch: fetchImpl,
      reportInstalls: false,
    });
    await client.getCustomerId();

    const viewId = client.logPaywallShown({ placementKey: "revnix_preview" });
    expect(viewId).toMatch(/^rvx_view_[0-9a-f]{32}$/);
    client.logPaywallClosed(viewId, { placementKey: "revnix_preview" });
    client.logPaywallEvent("selected", viewId, {
      placementKey: "revnix_preview",
    });
    await new Promise((r) => setTimeout(r, 0));

    expect(fetchImpl).not.toHaveBeenCalled();
  });
});

describe("logAdRevenue", () => {
  test("posts revenue, currency and only the set optional fields", async () => {
    const fetchImpl = mockFetch({
      status: 201,
      body: { eventId: "evt1", seq: 1, duplicate: false },
    });
    const client = new RevnixClient({
      ...CONFIG,
      fetch: fetchImpl,
      reportInstalls: false,
    });
    const id = await client.getCustomerId();

    client.logAdRevenue({
      revenue: 0.0032,
      currency: "USD",
      network: "admob",
    });
    await new Promise((r) => setTimeout(r, 0));

    const call = lastCall(fetchImpl);
    expect(call.url).toBe("https://demo.convex.site/v1/ad-revenue");
    expect(call.method).toBe("POST");
    expect(call.body).toMatchObject({
      customerId: id,
      revenue: 0.0032,
      currency: "USD",
      network: "admob",
    });
    expect(call.body.mediation).toBeUndefined();
    expect(call.body.adUnit).toBeUndefined();
  });

  test("a non-positive revenue sends nothing", async () => {
    const fetchImpl = jest.fn<typeof fetch>();
    const client = new RevnixClient({
      ...CONFIG,
      fetch: fetchImpl,
      reportInstalls: false,
    });
    await client.getCustomerId();

    client.logAdRevenue({ revenue: 0, currency: "USD" });
    client.logAdRevenue({ revenue: -1, currency: "USD" });
    await new Promise((r) => setTimeout(r, 0));

    expect(fetchImpl).not.toHaveBeenCalled();
  });
});

describe("track", () => {
  test("posts event, properties and a fresh eventId in a batch", async () => {
    const fetchImpl = mockFetch({ body: { results: [{ status: 201 }] } });
    const client = new RevnixClient({
      ...CONFIG,
      fetch: fetchImpl,
      reportInstalls: false,
    });
    const id = await client.getCustomerId();

    await client.track("level_up", { level: 5, difficulty: "hard" });
    expect(fetchImpl).not.toHaveBeenCalled();
    await client.flushEvents();

    const call = lastCall(fetchImpl);
    expect(call.url).toBe("https://demo.convex.site/v1/events");
    expect(call.method).toBe("POST");
    expect(call.body.events).toHaveLength(1);
    expect(call.body.events[0]).toMatchObject({
      customerId: id,
      event: "level_up",
      properties: { level: 5, difficulty: "hard" },
    });
    expect(call.body.events[0].eventId).toEqual(expect.any(String));
    expect(call.body.events[0].eventId.length).toBeGreaterThan(0);
    client.dispose();
  });

  test("an invalid event name sends nothing", async () => {
    const fetchImpl = jest.fn<typeof fetch>();
    const client = new RevnixClient({
      ...CONFIG,
      fetch: fetchImpl,
      reportInstalls: false,
    });
    await client.getCustomerId();

    client.track("Level Up");
    await new Promise((r) => setTimeout(r, 0));

    expect(fetchImpl).not.toHaveBeenCalled();
  });
});

describe("event queue", () => {
  afterEach(() => {
    jest.restoreAllMocks();
  });

  const batchOk = (...statuses: number[]) =>
    new Response(JSON.stringify({ results: statuses.map((status) => ({ status })) }));

  async function queued(storage: RevnixStorage): Promise<Array<{ path: string; body: Record<string, unknown> }>> {
    return JSON.parse((await storage.getItem("revnix.eventQueue")) ?? "[]");
  }

  function sentEvents(fetchImpl: FetchMock, path = "/v1/events") {
    return fetchImpl.mock.calls
      .filter(([url]) => String(url).endsWith(path))
      .map(([, init]) => JSON.parse(String(init?.body)).events as Array<Record<string, unknown>>);
  }

  async function waitFor(condition: () => boolean | Promise<boolean>) {
    for (let i = 0; i < 100 && !(await condition()); i++) {
      await new Promise((r) => setTimeout(r, 5));
    }
    expect(await condition()).toBe(true);
  }

  function makeClient(fetchImpl: FetchMock, storage = memoryStorage(), extra = {}) {
    return new RevnixClient({
      ...CONFIG,
      storage,
      customerId: "cust-ev",
      reportInstalls: false,
      fetch: fetchImpl,
      ...extra,
    });
  }

  test("three tracks flush as one batch POST", async () => {
    const storage = memoryStorage();
    const fetchImpl = jest.fn<typeof fetch>().mockResolvedValue(batchOk(201, 201, 201));
    const client = makeClient(fetchImpl, storage);
    for (const name of ["a", "b", "c"]) await client.track(name);
    expect(await queued(storage)).toHaveLength(3);

    await client.flushEvents();

    expect(sentEvents(fetchImpl).map((batch) => batch.map((e) => e.event))).toEqual([
      ["a", "b", "c"],
    ]);
    expect(await queued(storage)).toEqual([]);
    client.dispose();
  });

  test("paywall events queue with eventId = viewId and occurredAt, on their own route", async () => {
    const fetchImpl = jest.fn<typeof fetch>().mockResolvedValue(batchOk(201));
    const client = makeClient(fetchImpl);
    await client.logPaywallEvent("restore", "view_1", { placementKey: "main" });
    expect(fetchImpl).not.toHaveBeenCalled();

    await client.flushEvents();

    const [batch] = sentEvents(fetchImpl, "/v1/paywalls/events");
    expect(batch).toEqual([
      expect.objectContaining({
        event: "restore",
        viewId: "view_1",
        eventId: "view_1",
        placementKey: "main",
        occurredAt: expect.any(Number),
      }),
    ]);
    expect(sentEvents(fetchImpl)).toHaveLength(0);
    client.dispose();
  });

  test("a retryable failure keeps the events; the next flush after the 30 s hold delivers", async () => {
    let now = 1_700_000_000_000;
    jest.spyOn(Date, "now").mockImplementation(() => now);
    const storage = memoryStorage();
    const fetchImpl = jest
      .fn<typeof fetch>()
      .mockResolvedValueOnce(new Response(JSON.stringify({ error: "down" }), { status: 503 }))
      .mockResolvedValue(batchOk(201, 201));
    const client = makeClient(fetchImpl, storage);
    await client.track("a");
    await client.track("b");

    await client.flushEvents();
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(await queued(storage)).toHaveLength(2);

    await client.flushEvents();
    expect(fetchImpl).toHaveBeenCalledTimes(1);

    now += 31_000;
    await client.flushEvents();
    expect(sentEvents(fetchImpl)[1]?.map((e) => e.event)).toEqual(["a", "b"]);
    expect(await queued(storage)).toEqual([]);
    client.dispose();
  });

  test("a non-JSON or ill-shaped 200 keeps the events", async () => {
    let now = 1_700_000_000_000;
    jest.spyOn(Date, "now").mockImplementation(() => now);
    const storage = memoryStorage();
    const fetchImpl = jest
      .fn<typeof fetch>()
      .mockResolvedValueOnce(new Response("<html>login</html>"))
      .mockResolvedValueOnce(new Response(JSON.stringify({ ok: true })));
    const client = makeClient(fetchImpl, storage);
    await client.track("a");

    await client.flushEvents();
    expect(await queued(storage)).toHaveLength(1);
    now += 31_000;
    await client.flushEvents();
    expect(fetchImpl).toHaveBeenCalledTimes(2);
    expect(await queued(storage)).toHaveLength(1);
    client.dispose();
  });

  test("a flush triggered inside the hold runs when the hold ends", async () => {
    let now = 1_700_000_000_000;
    jest.spyOn(Date, "now").mockImplementation(() => now);
    const storage = memoryStorage();
    await storage.setItem(
      "revnix.eventQueue",
      JSON.stringify([{ path: "/v1/events", body: { eventId: "e0", event: "seed" } }])
    );
    const diagnostics: string[] = [];
    const fetchImpl = jest
      .fn<typeof fetch>()
      .mockResolvedValueOnce(new Response(JSON.stringify({ error: "down" }), { status: 503 }))
      .mockResolvedValue(batchOk(201));
    const client = makeClient(fetchImpl, storage, {
      onDiagnostic: (d: { op: string }) => diagnostics.push(d.op),
    });
    await waitFor(() => diagnostics.includes("eventQueue"));

    now += 30_000 - 40;
    await client.flushEvents();
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    now += 1000;

    await waitFor(async () => (await queued(storage)).length === 0);
    expect(fetchImpl).toHaveBeenCalledTimes(2);
    client.dispose();
  });

  test("a rejected item is dropped with a diagnostic and the rest are removed", async () => {
    const storage = memoryStorage();
    const diagnostics: Array<{ op: string; error: unknown }> = [];
    const fetchImpl = jest.fn<typeof fetch>().mockResolvedValue(
      new Response(
        JSON.stringify({
          results: [{ status: 201 }, { status: 400, error: "bad properties" }, { status: 200 }],
        })
      )
    );
    const client = makeClient(fetchImpl, storage, {
      onDiagnostic: (d: { op: string; error: unknown }) => diagnostics.push(d),
    });
    for (const name of ["a", "b", "c"]) await client.track(name, undefined, { eventId: `id_${name}` });

    await client.flushEvents();

    expect(await queued(storage)).toEqual([]);
    const dropped = diagnostics.filter((d) => d.op === "eventQueue");
    expect(dropped).toHaveLength(1);
    expect(String((dropped[0]?.error as Error).message)).toContain("id_b");
    expect(String((dropped[0]?.error as Error).message)).toContain("400 bad properties");
    client.dispose();
  });

  test("an event queued mid-flush survives the flush", async () => {
    const storage = memoryStorage();
    let respond!: (r: Response) => void;
    const fetchImpl = jest
      .fn<typeof fetch>()
      .mockReturnValueOnce(new Promise<Response>((r) => (respond = r)));
    const client = makeClient(fetchImpl, storage);
    await client.track("first");
    const flushed = client.flushEvents();
    await waitFor(() => fetchImpl.mock.calls.length === 1);

    await client.track("late");
    respond(batchOk(201));
    await flushed;

    expect((await queued(storage)).map((e) => e.body.event)).toEqual(["late"]);
    client.dispose();
  });

  test("a full queue drops the oldest event", async () => {
    const storage = memoryStorage();
    await storage.setItem(
      "revnix.eventQueue",
      JSON.stringify(
        Array.from({ length: 1000 }, (_, i) => ({
          path: "/v1/events",
          body: { eventId: `e${i}`, event: "seed" },
        }))
      )
    );
    const diagnostics: string[] = [];
    const fetchImpl = jest.fn<typeof fetch>().mockRejectedValue(new Error("offline"));
    const client = makeClient(fetchImpl, storage, {
      onDiagnostic: (d: { error: unknown }) => diagnostics.push(String((d.error as Error).message)),
    });

    await client.track("newest");

    const events = await queued(storage);
    expect(events).toHaveLength(1000);
    expect(events[0]?.body.eventId).toBe("e1");
    expect(events[999]?.body.event).toBe("newest");
    expect(diagnostics.some((m) => m.includes("queue full"))).toBe(true);
    client.dispose();
  });

  test("events left from a previous launch flush once after construction", async () => {
    const storage = memoryStorage();
    await storage.setItem(
      "revnix.eventQueue",
      JSON.stringify([{ path: "/v1/events", body: { eventId: "e0", event: "seed" } }])
    );
    const fetchImpl = jest.fn<typeof fetch>().mockResolvedValue(batchOk(201));
    const client = makeClient(fetchImpl, storage);

    await waitFor(async () => (await queued(storage)).length === 0);
    expect(sentEvents(fetchImpl)).toEqual([[{ eventId: "e0", event: "seed" }]]);
    client.dispose();
  });

  test("going to the background flushes", async () => {
    let handler: ((state: "foreground" | "background") => void) | undefined;
    const fetchImpl = jest.fn<typeof fetch>().mockResolvedValue(batchOk(201));
    const client = makeClient(fetchImpl, memoryStorage(), {
      lifecycle: {
        onStateChange: (h: typeof handler) => {
          handler = h;
          return () => {};
        },
      },
    });
    await client.track("a");
    expect(fetchImpl).not.toHaveBeenCalled();

    handler?.("background");

    await waitFor(() => sentEvents(fetchImpl).length === 1);
    client.dispose();
  });
});

describe("setAttribution", () => {
  test("posts provider, network and only the set optional fields", async () => {
    const fetchImpl = mockFetch({ status: 200, body: {} });
    const client = new RevnixClient({
      ...CONFIG,
      fetch: fetchImpl,
      reportInstalls: false,
    });
    const id = await client.getCustomerId();

    client.setAttribution({
      provider: "adjust",
      network: "Facebook Installs",
      campaign: "summer_sale",
    });
    await new Promise((r) => setTimeout(r, 0));

    const call = lastCall(fetchImpl);
    expect(call.url).toBe("https://demo.convex.site/v1/attribution");
    expect(call.method).toBe("POST");
    expect(call.body).toMatchObject({
      customerId: id,
      provider: "adjust",
      network: "Facebook Installs",
      campaign: "summer_sale",
    });
    expect(call.body.adGroup).toBeUndefined();
    expect(call.body.creative).toBeUndefined();
  });

  test("an identical repeat sends nothing; a changed payload sends again", async () => {
    const fetchImpl = mockFetch({ status: 200, body: {} });
    const client = new RevnixClient({
      ...CONFIG,
      fetch: fetchImpl,
      reportInstalls: false,
    });
    await client.getCustomerId();

    client.setAttribution({ provider: "adjust", network: "Facebook Installs" });
    await new Promise((r) => setTimeout(r, 0));
    expect(fetchImpl).toHaveBeenCalledTimes(1);

    client.setAttribution({ provider: "adjust", network: "Facebook Installs" });
    await new Promise((r) => setTimeout(r, 0));
    expect(fetchImpl).toHaveBeenCalledTimes(1);

    client.setAttribution({ provider: "adjust", network: "Google Installs" });
    await new Promise((r) => setTimeout(r, 0));
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });
});

describe("setPushToken", () => {
  test("posts once and dedupes an identical repeat", async () => {
    const fetchImpl = mockFetch(
      { status: 200, body: {} },
      { status: 200, body: {} }
    );
    const client = new RevnixClient({
      ...CONFIG,
      fetch: fetchImpl,
      reportInstalls: false,
      device: { platform: "ios" },
    });
    const id = await client.getCustomerId();

    client.setPushToken("abc123");
    await new Promise((r) => setTimeout(r, 0));
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    const call = lastCall(fetchImpl);
    expect(call.url).toBe("https://demo.convex.site/v1/push-token");
    expect(call.method).toBe("POST");
    expect(call.body).toMatchObject({
      customerId: id,
      platform: "ios",
      token: "abc123",
    });

    client.setPushToken("abc123");
    await new Promise((r) => setTimeout(r, 0));
    expect(fetchImpl).toHaveBeenCalledTimes(1);

    client.setPushToken("def456");
    await new Promise((r) => setTimeout(r, 0));
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });

  test("the same token re-posts for a new customer after logout", async () => {
    const fetchImpl = mockFetch(
      { status: 200, body: {} },
      { status: 200, body: {} }
    );
    const client = new RevnixClient({
      ...CONFIG,
      fetch: fetchImpl,
      reportInstalls: false,
      device: { platform: "ios" },
    });
    await client.getCustomerId();

    client.setPushToken("abc123");
    await new Promise((r) => setTimeout(r, 0));
    expect(fetchImpl).toHaveBeenCalledTimes(1);

    const newId = await client.logout();
    client.setPushToken("abc123");
    await new Promise((r) => setTimeout(r, 0));
    expect(fetchImpl).toHaveBeenCalledTimes(2);
    expect(lastCall(fetchImpl).body).toMatchObject({
      customerId: newId,
      platform: "ios",
      token: "abc123",
    });
  });

  test("skips on web", async () => {
    const fetchImpl = mockFetch({ status: 200, body: {} });
    const client = new RevnixClient({
      ...CONFIG,
      fetch: fetchImpl,
      reportInstalls: false,
      device: { platform: "web" },
    });
    await client.getCustomerId();

    client.setPushToken("abc123");
    await new Promise((r) => setTimeout(r, 0));
    expect(fetchImpl).not.toHaveBeenCalled();
  });
});

// CTO-SCALE-REVIEW M5: omitting `storage` used to silently run memory-only —
// every launch a new anonymous customer + a new install report. Now the web
// falls back to localStorage automatically, and truly memory-only mode warns
// loudly and never fabricates installs.
describe("M5: storage default behavior", () => {
  test("web: no storage configured → localStorage picked up automatically", async () => {
    const backing = new Map<string, string>();
    (globalThis as { localStorage?: unknown }).localStorage = {
      getItem: (k: string) => backing.get(k) ?? null,
      setItem: (k: string, v: string) => void backing.set(k, v),
      removeItem: (k: string) => void backing.delete(k),
    };
    try {
      const fetchImpl = mockFetch({
        status: 201,
        body: { eventId: "evt1", seq: 1, duplicate: false },
      });
      const client = new RevnixClient({ ...CONFIG, fetch: fetchImpl });
      const id = await client.getCustomerId();
      await new Promise((r) => setTimeout(r, 0));
      // Persistent → the install IS reported, once.
      expect(fetchImpl).toHaveBeenCalledTimes(1);

      // A second client (same runtime = same localStorage) resumes the id —
      // no phantom new customer, no second install.
      const again = new RevnixClient({ ...CONFIG, fetch: fetchImpl });
      expect(await again.getCustomerId()).toBe(id);
      await new Promise((r) => setTimeout(r, 0));
      expect(fetchImpl).toHaveBeenCalledTimes(1);
    } finally {
      delete (globalThis as { localStorage?: unknown }).localStorage;
    }
  });

  test("memory-only (no storage, no localStorage): warns once and never reports installs", async () => {
    const warn = jest.spyOn(console, "warn").mockImplementation(() => {});
    try {
      const fetchImpl = jest.fn<typeof fetch>();
      const client = new RevnixClient({ ...CONFIG, fetch: fetchImpl });
      const id = await client.getCustomerId();
      await new Promise((r) => setTimeout(r, 0));

      expect(id).toMatch(/^rvx_anon_/); // the client still works…
      expect(fetchImpl).not.toHaveBeenCalled(); // …but fabricates NO install
      expect(
        warn.mock.calls.some(
          (c) => typeof c[0] === "string" && c[0].includes("[revnix]")
        )
      ).toBe(true);
    } finally {
      warn.mockRestore();
    }
  });

  test("an explicit adapter keeps full behavior (installs report)", async () => {
    const fetchImpl = mockFetch({
      status: 201,
      body: { eventId: "evt1", seq: 1, duplicate: false },
    });
    const client = new RevnixClient({
      ...CONFIG,
      storage: memoryStorage(), // explicitly chosen → developer's call
      fetch: fetchImpl,
    });
    await client.getCustomerId();
    await new Promise((r) => setTimeout(r, 0));
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });
});

// CTO-SCALE-REVIEW M9: read-your-writes. registerPurchase re-fetches
// entitlements until the response cursor covers the purchase's seq, so the
// caller (and the C7 cache) can't observe pre-purchase state right after
// buying.
describe("M9: read-your-writes after registerPurchase", () => {
  const PURCHASE = {
    productId: "pro.monthly",
    source: "apple" as const,
    token: "orig-1",
    transactionId: "txn-1",
    occurredAt: 1,
  };
  const ENT = (cursor: number, isActive: boolean) => ({
    body: {
      customerId: "rvx_anon_x",
      cursor,
      entitlements: [{ entitlementId: "pro", isActive }],
    },
    signedFor: "rvx_anon_x",
  });

  test("polls until the cursor covers the purchase, then caches the fresh read", async () => {
    const storage = memoryStorage();
    const fetchImpl = mockFetch(
      { status: 201, body: { eventId: "e1", seq: 5, duplicate: false, customerId: "rvx_anon_x" } },
      ENT(3, false), // first read: ledger cursor behind the purchase
      ENT(5, true)   // caught up — entitlement visible
    );
    const client = new RevnixClient({
      ...CONFIG,
      customerId: "rvx_anon_x",
      storage,
      fetch: fetchImpl,
      reportInstalls: false,
      readYourWritesDelaysMs: [1, 1, 1],
    });
    const result = await client.registerPurchase(PURCHASE);
    expect(result.seq).toBe(5);
    // purchase POST + 2 entitlement GETs
    expect(fetchImpl).toHaveBeenCalledTimes(3);
    // The C7 cache now holds the POST-purchase state.
    const cached = await client.getCachedEntitlements();
    expect(cached?.cursor).toBe(5);
    expect(cached?.entitlements[0]).toMatchObject({ entitlementId: "pro", isActive: true });
  });

  test("gives up after the delays run out — the purchase still resolves", async () => {
    const fetchImpl = mockFetch(
      { status: 201, body: { eventId: "e1", seq: 9, duplicate: false, customerId: "rvx_anon_x" } },
      ENT(2, false),
      ENT(2, false)
    );
    const client = new RevnixClient({
      ...CONFIG,
      customerId: "rvx_anon_x",
      storage: memoryStorage(),
      fetch: fetchImpl,
      reportInstalls: false,
      readYourWritesDelaysMs: [1],
    });
    const result = await client.registerPurchase(PURCHASE);
    expect(result.seq).toBe(9); // never throws, never spins forever
    expect(fetchImpl).toHaveBeenCalledTimes(3);
  });

  test("an unsigned read never satisfies the poll or reaches the cache", async () => {
    const { signedFor: _, ...unsigned } = ENT(5, true);
    const fetchImpl = mockFetch(
      { status: 201, body: { eventId: "e1", seq: 5, duplicate: false, customerId: "rvx_anon_x" } },
      ENT(3, false),
      unsigned,
      unsigned
    );
    const client = new RevnixClient({
      ...CONFIG,
      customerId: "rvx_anon_x",
      storage: memoryStorage(),
      fetch: fetchImpl,
      reportInstalls: false,
      readYourWritesDelaysMs: [1, 1],
    });
    await client.registerPurchase(PURCHASE);
    expect(fetchImpl).toHaveBeenCalledTimes(4);
    const cached = await client.getCachedEntitlements();
    expect(cached?.cursor).toBe(3);
    expect(cached?.entitlements[0]?.isActive).toBe(false);
  });

  test("an entitlements failure never fails the registered purchase", async () => {
    const fetchImpl = jest.fn<typeof fetch>();
    fetchImpl.mockResolvedValueOnce(
      new Response(
        JSON.stringify({ eventId: "e1", seq: 2, duplicate: false, customerId: "rvx_anon_x" }),
        { status: 201 }
      )
    );
    fetchImpl.mockRejectedValue(new Error("offline right after purchase"));
    const client = new RevnixClient({
      ...CONFIG,
      customerId: "rvx_anon_x",
      storage: memoryStorage(),
      fetch: fetchImpl,
      reportInstalls: false,
      readYourWritesDelaysMs: [1],
    });
    await expect(client.registerPurchase(PURCHASE)).resolves.toMatchObject({ seq: 2 });
  });
});

// REV-204 (L10): SDK hygiene contracts.
describe("REV-204 hygiene", () => {
  test("public http:// baseUrl is refused; localhost is allowed", () => {
    expect(
      () =>
        new RevnixClient({
          apiKey: "rvx_pk_test_abc",
          baseUrl: "http://api.example.com",
          storage: memoryStorage(),
          reportInstalls: false,
        })
    ).toThrow(/https/);
    expect(
      () =>
        new RevnixClient({
          apiKey: "rvx_pk_test_abc",
          baseUrl: "http://localhost:8187",
          storage: memoryStorage(),
          reportInstalls: false,
        })
    ).not.toThrow();
  });

  test("entitlement cache keeps multiple customers (identify/logout survives offline)", async () => {
    const storage = memoryStorage();
    const body = (id: string) => ({
      customerId: id,
      cursor: 1,
      entitlements: [{ entitlementId: "pro", isActive: true, sources: [] }],
    });
    const fetchA = jest
      .fn<typeof fetch>()
      .mockImplementation(async () => signedResponse(body("cust-a"), "cust-a"));
    const a = new RevnixClient({
      ...CONFIG,
      storage,
      customerId: "cust-a",
      reportInstalls: false,
      fetch: fetchA,
    });
    await a.getEntitlements();

    const fetchB = jest
      .fn<typeof fetch>()
      .mockImplementationOnce(async () => signedResponse(body("cust-b"), "cust-b"))
      .mockRejectedValue(new Error("offline"));
    const b = new RevnixClient({
      ...CONFIG,
      storage,
      customerId: "cust-b",
      reportInstalls: false,
      fetch: fetchB,
      entitlementsTtlMs: 0,
    });
    await b.getEntitlements(); // caches cust-b WITHOUT dropping cust-a
    // Offline read for cust-a still has a gate (old single-slot cache lost it).
    const backToA = new RevnixClient({
      ...CONFIG,
      storage,
      customerId: "cust-a",
      reportInstalls: false,
      fetch: jest.fn<typeof fetch>().mockRejectedValue(new Error("offline")),
    });
    const cached = await backToA.getCachedEntitlements();
    expect(cached?.entitlements[0]?.entitlementId).toBe("pro");
  });

  test("a throwing storage adapter still yields a customer id", async () => {
    const broken = {
      getItem: () => {
        throw new Error("quota");
      },
      setItem: () => {
        throw new Error("quota");
      },
    };
    const client = new RevnixClient({
      ...CONFIG,
      storage: broken,
      reportInstalls: false,
      fetch: jest.fn<typeof fetch>().mockRejectedValue(new Error("offline")),
    });
    // Old behavior: customerIdPromise rejected forever → every call died here.
    const id = await client.getCustomerId();
    expect(id).toMatch(/^rvx_anon_/);
  });
});

describe("redeemWebPurchase", () => {
  const CODE = `rvx_web_${"a1".repeat(16)}`;
  const make = (fetchImpl: FetchMock, storage = memoryStorage()) =>
    new RevnixClient({
      ...CONFIG,
      apiKey: "rvx_pk_test_abc",
      storage,
      fetch: fetchImpl,
      reportInstalls: false,
    });

  test("posts the code from the opening link with this customer's id", async () => {
    const fetchImpl = jest.fn<typeof fetch>();
    const client = make(fetchImpl);
    const customerId = await client.getCustomerId();
    fetchImpl.mockResolvedValueOnce(
      new Response(JSON.stringify({ customerId, redeemed: true }), { status: 200 })
    );
    expect(await client.redeemWebPurchase(`voigu://open?x=1&revnix_web=${CODE}`)).toBe(true);
    const call = lastCall(fetchImpl);
    expect(call.url).toBe("https://demo.convex.site/v1/web-purchases/redeem");
    expect(call.method).toBe("POST");
    expect(call.body).toEqual({ customerId, code: CODE });
    expect(await client.getCustomerId()).toBe(customerId);
  });

  test("a bare or encoded code works too", async () => {
    for (const input of [` ${CODE} `, `https://a.test/o#revnix_web=${CODE.replace(/_/g, "%5F")}`]) {
      const fetchImpl = jest.fn<typeof fetch>();
      const client = make(fetchImpl);
      const customerId = await client.getCustomerId();
      fetchImpl.mockResolvedValueOnce(
        new Response(JSON.stringify({ customerId, redeemed: true }), { status: 200 })
      );
      expect(await client.redeemWebPurchase(input)).toBe(true);
      expect(lastCall(fetchImpl).body.code).toBe(CODE);
    }
  });

  test("a link without a Revnix code is false and sends nothing", async () => {
    const fetchImpl = jest.fn<typeof fetch>();
    const client = make(fetchImpl);
    for (const input of [
      "voigu://open",
      "voigu://open?revnix_web=cust-1",
      "voigu://open?revnix_web=%E0%A4",
      "",
      "rvx_anon_1",
    ]) {
      expect(await client.redeemWebPurchase(input)).toBe(false);
    }
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  test("the server's canonical id is adopted", async () => {
    const storage = memoryStorage();
    const fetchImpl = jest.fn<typeof fetch>();
    const client = make(fetchImpl, storage);
    await client.getCustomerId();
    fetchImpl.mockResolvedValueOnce(
      new Response(JSON.stringify({ customerId: "user-42", redeemed: true }), { status: 200 })
    );
    await client.redeemWebPurchase(CODE);
    expect(await client.getCustomerId()).toBe("user-42");
  });

  test("a 409 for a code another account took becomes a RevnixError", async () => {
    const fetchImpl = jest.fn<typeof fetch>();
    const client = make(fetchImpl);
    await client.getCustomerId();
    fetchImpl.mockResolvedValueOnce(
      new Response(
        JSON.stringify({ error: "This web purchase is already linked to another account." }),
        { status: 409 }
      )
    );
    const before = await client.getCustomerId();
    const err = await client.redeemWebPurchase(CODE).catch((e) => e);
    expect(err).toBeInstanceOf(RevnixError);
    expect(err).not.toBeInstanceOf(PurchaseBlockedError);
    expect(err.status).toBe(409);
    expect(err.message).toContain("already linked");
    expect(await client.getCustomerId()).toBe(before);
  });

  const ENT = (cursor: number, isActive: boolean) => ({
    body: { customerId: "rvx_anon_x", cursor, entitlements: [{ entitlementId: "pro", isActive }] },
    signedFor: "rvx_anon_x",
  });
  const waiting = (fetchImpl: FetchMock) =>
    new RevnixClient({
      ...CONFIG,
      customerId: "rvx_anon_x",
      storage: memoryStorage(),
      fetch: fetchImpl,
      reportInstalls: false,
      readYourWritesDelaysMs: [1, 1],
    });

  test("waits until the entitlements read covers the redeem", async () => {
    const fetchImpl = mockFetch(
      { body: { customerId: "rvx_anon_x", redeemed: true, seq: 7 } },
      ENT(4, false),
      ENT(7, true)
    );
    const client = waiting(fetchImpl);
    expect(await client.redeemWebPurchase(CODE)).toBe(true);
    const urls = fetchImpl.mock.calls.map(([url]) => String(url));
    expect(urls[0]).toMatch(/\/v1\/web-purchases\/redeem$/);
    expect(urls.slice(1)).toEqual([
      "https://demo.convex.site/v1/customers/rvx_anon_x/entitlements",
      "https://demo.convex.site/v1/customers/rvx_anon_x/entitlements",
    ]);
    expect((await client.getCachedEntitlements())?.entitlements[0]).toMatchObject({ isActive: true });
  });

  test("a 404 is tried again on the delays, then thrown", async () => {
    const notYet = { status: 404, body: { error: "No web purchase was found for this code." } };
    const later = mockFetch(notYet, { body: { customerId: "rvx_anon_x", redeemed: true } });
    expect(await waiting(later).redeemWebPurchase(CODE)).toBe(true);
    expect(later).toHaveBeenCalledTimes(2);

    const never = mockFetch(notYet, notYet, notYet);
    const err = await waiting(never).redeemWebPurchase(CODE).catch((e) => e);
    expect(err).toBeInstanceOf(RevnixError);
    expect(err.status).toBe(404);
    expect(never).toHaveBeenCalledTimes(3);
  });
});

describe("checkout", () => {
  const make = (fetchImpl: FetchMock, apiKey = "rvx_pk_test_abc") =>
    new RevnixClient({
      ...CONFIG,
      apiKey,
      storage: memoryStorage(),
      fetch: fetchImpl,
      reportInstalls: false,
    });
  const urls = { successUrl: "https://a.test/ok", cancelUrl: "https://a.test/no" };

  test("posts to /v1/checkout and returns the url", async () => {
    const fetchImpl = mockFetch({ body: { url: "https://checkout.stripe.com/c/1" } });
    const client = make(fetchImpl);
    const customerId = await client.getCustomerId();
    expect(await client.checkout("pro.monthly", urls)).toBe(
      "https://checkout.stripe.com/c/1"
    );
    const call = lastCall(fetchImpl);
    expect(call.url).toBe("https://demo.convex.site/v1/checkout");
    expect(call.method).toBe("POST");
    expect(call.headers.Authorization).toBe("Bearer rvx_pk_test_abc");
    expect(call.body).toEqual({ customerId, productId: "pro.monthly", ...urls });
  });

  test("an error answer becomes a RevnixError", async () => {
    const fetchImpl = mockFetch({
      status: 409,
      body: { error: "Stripe is not connected." },
    });
    const err = await make(fetchImpl).checkout("pro.monthly", urls).catch((e) => e);
    expect(err).toBeInstanceOf(RevnixError);
    expect(err.status).toBe(409);
    expect(err.message).toContain("Stripe is not connected.");
  });

  test("a missing productId fails before any request", async () => {
    const fetchImpl = mockFetch();
    await expect(make(fetchImpl).checkout("", urls)).rejects.toThrow(/productId/);
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  test("a missing successUrl or cancelUrl fails before any request", async () => {
    const fetchImpl = mockFetch();
    const client = make(fetchImpl);
    await expect(
      client.checkout("pro.monthly", { cancelUrl: urls.cancelUrl } as never)
    ).rejects.toThrow(/successUrl and cancelUrl/);
    await expect(
      client.checkout("pro.monthly", { successUrl: urls.successUrl } as never)
    ).rejects.toThrow(/successUrl and cancelUrl/);
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  test("after identify the request carries the identified customer id", async () => {
    const fetchImpl = mockFetch(
      { body: { canonicalId: "user-1", merged: true } },
      { body: { url: "https://checkout.stripe.com/c/2" } }
    );
    const client = make(fetchImpl, "rvx_sk_test_abc");
    await client.identify("user-1");
    await client.checkout("pro.monthly", urls);
    expect(lastCall(fetchImpl).body).toEqual({
      customerId: "user-1",
      productId: "pro.monthly",
      ...urls,
    });
  });
});
