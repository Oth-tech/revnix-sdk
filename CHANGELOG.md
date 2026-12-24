# Changelog

## Unreleased

## 2.3.12 (2026-12-24)

No SDK changes. Forced release 2b4a252; the package contents are identical to 2.3.11.

## 2.3.11 (2026-12-22)

No SDK changes. Forced release 42d0d61; the package contents are identical to 2.3.10.

## 2.3.10 (2026-12-21)

### Added

- Block paywalls can branch between intro screens. A `next` block with `goto` set to a screen number opens that screen, and `goto: "paywall"` opens the paywall. `back` returns to the screen the customer came from.
- `client.redeemWebPurchase(linkOrCode)` gives a purchase made on a Revnix paywall link to the current customer. When your app opens from the Open button on the link's thank-you page, pass the link it was opened with. If the payment has not reached Revnix yet, it tries again for a few seconds. It resolves `true` once the purchase is the customer's and `false` when the link carries no Revnix code. Needs the matching Revnix server.
- `RevnixCustomerCenter` in `react-native-revnix/ui` shows active subscriptions, restores purchases and runs a cancel flow. It asks why the customer is leaving, can show a paywall offer for that reason, then opens the store's subscription page. Also new: `client.cancelReasons()` and `showManageSubscriptions(androidPackage?, sku?)`. Cancel reasons need the matching Revnix server; an older server sends none, and cancel then goes straight to the store page.
- `client.purchase()` takes an optional `replace` flag. On Android it replaces the one active subscription with the new product, with time proration, instead of adding a second subscription. It refuses with code `replace_refused` when the customer has more than one. The Customer Center sets it for its offers; other purchases are unchanged. Custom store adapters receive it as `replace` in `StoreAdapter.purchase` options, and the Android native module gains `purchaseReplacing`.

## 2.3.9 (2026-12-19)

No SDK changes. Forced release 4d5a3a8; the package contents are identical to 2.3.8.

## 2.3.8 (2026-12-18)

### Changed

- Google Play Billing Library bumped from 8.3.0 to 9.1.0. On devices where the Play Store is blocked (for example OEM kids modes) Google now reports BILLING_UNAVAILABLE instead of ERROR.

## 2.3.7 (2026-12-16)

### Added

- `client.checkout(productId, { successUrl, cancelUrl })` starts a Stripe web checkout and returns the Stripe URL. Your app sends the customer there. Browsers can call it directly, because the server now answers CORS for this one route.

## 2.3.6 (2026-12-14)

No SDK changes. Forced release 7d64a1a; the package contents are identical to 2.3.5.

## 2.3.5 (2026-12-12)

No SDK changes. Forced release b9a9992; the package contents are identical to 2.3.4.

## 2.3.4 (2026-12-10)

No SDK changes. Forced release 56f1d90; the package contents are identical to 2.3.3.

## 2.3.3 (2026-12-08)

No SDK changes. Forced release c49a6ff; the package contents are identical to 2.3.2.

## 2.3.2 (2026-12-08)

No SDK changes. Forced release 890f710; the package contents are identical to 2.3.1.

## 2.3.1 (2026-12-04)

No SDK changes. Forced release ec1e183; the package contents are identical to 2.3.0.

## 2.3.0 (2026-12-04)

No SDK changes. Forced release 75bfaae; the package contents are identical to 2.0.2.

## 2.0.2 (2026-12-01)

### Changed

- Entitlement reads send `If-None-Match`; when nothing changed the server answers with a signed 304 and no body, and the stored copy is reused.

## 2.0.1 (2026-12-01)

Ship this release after the Revnix server signs entitlement responses (`ENTITLEMENT_SIGNING_KEY` set on the deployment). Against an unsigned server every entitlement read fails.

### Changed

- Entitlements are now signature-checked, like the native SDKs. The live `GET /v1/customers/{id}/entitlements` response must carry a valid `Revnix-Signature` from a pinned Revnix key; otherwise it is rejected as a retryable error and the last verified cached snapshot serves (within the offline window). With no cache the call throws and `isEntitled` is false.
- The offline cache now stores the signed body and is re-verified on every read. Entries written by older versions are ignored, so the first offline launch after upgrading has no cache.
- New runtime dependencies `@noble/curves` 1.9.7 and `@noble/hashes` 1.8.0 for the P-256 check (Hermes has no WebCrypto).
- Browser apps that proxy `/v1` must forward the `Revnix-Signed-At` and `Revnix-Signature` response headers.

## 2.0.0 (2026-11-25)

No SDK changes. Forced release 55ceaf4; the package contents are identical to 1.11.0.

## 1.11.0 (2026-10-29)

### Added

- `logPaywallShown({ productsShown })`: the plans the paywall drew with the localized price label on each (`{ productId, priceLabel?, amountMinor?, currency? }`, exported as `PaywallProductShown`). Trimmed to 20 entries and 64 characters per label before sending. `RevnixPaywall` fills it from its packages automatically.

## 1.9.0 (2026-10-22)

Ship this release after the matching Revnix server update: iOS now posts revoked transactions, which an older server would book as purchases.

### Added

- `consumableProductIds` config option: Google Play purchases of these products are consumed after Revnix records them, so they can be bought again. If the server is unreachable the purchase is acknowledged and queued, and consumed on a later restore. Consumables acknowledged by older versions are consumed on the next launch once listed.
- `PurchaseAlreadyOwnedError`: thrown by `purchase()` when a listed consumable is still owned. Nothing was charged; grant nothing and let the user buy again.

### Changed

- iOS: revoked StoreKit 2 transactions (refunds, Family Sharing removal) are now reported to the server instead of dropped.
- `handleDeepLink` reports only scheme, host, path and known attribution query params (utm_*, campaign_id, pid, gclid, gbraid, wbraid, ttclid, sccid, twclid, revnix_link, web_id and similar). Other query params, the fragment and credentials are dropped before upload. `resolveDeepLink` still sends the full URL.
- Native `finish` takes a `consume` flag (iOS `RevnixStore.finish(transactionId, consume)`); `StoreAdapter.finish(transactionId, consume?)` and `StoreTransaction` gain `acknowledged` and `alreadyOwned`. Custom store adapters and native module forks need to match.

## 1.8.0 (2026-10-14)

### Added

- Paywall blocks: onboarding `screens` (intro screens shown before the paywall, with progress dots) and the `next` / `back` block actions that move between them. A design without `screens` renders as before.

## 1.7.0 (2026-10-13)

### Added

- **`advertisingId`** config option and `nativeAdvertisingId` from `react-native-revnix/store`: stores the Google Advertising ID on the customer as `gps_adid` at launch, resent only when it changes and deleted after an opt-out. Android needs `com.google.android.gms:play-services-ads-identifier` and the `com.google.android.gms.permission.AD_ID` permission in the app; without them, or after an opt-out, nothing is stored.
- **`deviceIntegrity`** config option and `nativeDeviceIntegrity` from `react-native-revnix/store`: attaches Apple App Attest / Google Play Integrity evidence to `POST /v1/installs` and `POST /v1/attribution`, once per customer, bounded to 10 s. Android adds `com.google.android.play:integrity:1.6.0`.
- Paywall blocks: `timer` (countdown to a date or from when the paywall opens), `video` (drawn as its poster; React Native has no built-in player), `toggle` (free-trial switch that flips the selected package) and the card `carousel` layout (swipeable pages with dots and optional auto-advance).

## 1.6.0 (2026-10-12)

### Added

- **`flushEvents()`**: send every queued `track` and paywall interaction
  event now.
- **`preload(placementKeys)`**: fetch placements ahead of time so the next
  `resolvePlacement` answers from the cache. Never throws.
- **`prefetchPaywallImages(resolution)`** from `react-native-revnix/ui`:
  warms React Native's image cache with the paywall's hero, image-block and
  background images.

### Changed

- `track` and `logPaywallEvent` queue to storage (`revnix.eventQueue`, newest
  1000 kept) and resolve once queued. Events go out in batches of up to 100
  to `POST /v1/events` / `POST /v1/paywalls/events`: at 20 queued, 10 s after
  the first, when the app goes to the background, and on the next launch. A
  transient failure keeps them and holds sends for 30 s. Paywall events now
  always carry `eventId` (the `viewId` by default).
- `resolvePlacement` answers instantly from a cache under 24 h old fetched
  for the same customer since the last `setAttributes` or purchase, and
  refreshes it in the background. A 401/403/404/409 seen by that refresh
  drops the cache.
- With a cached entitlements snapshot, the network read times out after 3 s
  (or `requestTimeoutMs`, if lower) and the cache answers.
- The pending-purchase queue keeps the newest 100 and drops purchases queued
  more than 30 days ago.

## 1.5.0 (2026-10-08)

Changes since 1.4.2 were not recorded here; see the commit log.

## 1.4.2 (2026-10-08)

### Changed

- Package renamed to `react-native-revnix`; `revnix-react` is no longer
  published. Install `react-native-revnix` and change imports to
  `react-native-revnix` / `react-native-revnix/ui`.

## 1.4.0 (2026-10-06)

### Added

- **`Revnix.setLocale(tag?)`** (also `setLocale` from `revnix-react/ui`):
  forces every designed paywall mounted after the call into `tag`'s
  language; no argument clears it.
- `linkLabels(locale)` export.

### Changed

- The links block's Restore, Terms and Privacy labels are localized (43
  languages, English fallback).

## 1.3.0 (2026-10-02)

### Added

- **`track(event, properties?, options?)`**: report one custom in-app event
  to `POST /v1/events`, recorded as `custom.<event>` in the ledger. `event`
  must match `^[a-z0-9_]{1,64}$`; an invalid name sends nothing. Not for
  purchases, which report through `registerPurchase`. Fire-and-forget, like
  `logAdRevenue`.
- **`setAttribution(attribution)`**: forward an MMP's attribution callback
  (Adjust, AppsFlyer, Singular, Branch, Kochava, Tenjin, Airbridge) to
  `POST /v1/attribution` so Revnix credits revenue to the right
  network/campaign. Fire-and-forget, like `logAdRevenue`.
- **`setPushToken(token)`**: register the device's push token with
  `POST /v1/push-token` so Revnix can measure uninstalls. Fire-and-forget,
  like `logAdRevenue`.

## 1.2.4 (2026-09-26)

### Added

- **`logAdRevenue(input)`**: report one ad impression's payout (revenue,
  currency, and optional network/mediation/adUnit/placement/format) to
  `POST /v1/ad-revenue`. Fire-and-forget, like the other beacons; a
  non-positive or non-finite `revenue` sends nothing.
- **`getAttribution()` / `onAttribution`**: the install-attribution verdict:
  `installMatch`, `attributedAt`, the campaign facts frozen at judgment time,
  `linkToken`, and `reattributedAt` when a later signal re-attributed the
  customer, from `GET /v1/customers/{id}/attribution`. `onAttribution` fires
  after the cold-start install report and again whenever the verdict changes
  (a late Play referrer, an ASA token resolving, a re-attribution),
  de-duplicated via storage. The SDK never fetches it on its own unless
  `onAttribution` is set. Never throws.
- **`session_start` now reports `previousSessionMs`**: the previous session's
  wall-clock length (background time minus its start), sent on the next
  session's trigger so the server can stamp it onto that prior
  `session.started` event.
- **Web: the landing URL is reported as a deep link** when `document` is
  present and the query carries `utm_*` or `revnix_link` params, so web
  visitors get `link.*` attribution with no host code; a host's own
  `handleDeepLink` call with that same landing URL is skipped once to avoid
  double-reporting.

## 1.2.3 (2026-09-22)

### Added

- **`handleAttributionToken(token)`**: the Apple Search Ads half of install
  attribution. `AAAttribution.attributionToken()` has no JavaScript binding,
  so a host mints the token in a native module and hands the raw string here;
  it rides along with the install and resolves to Apple's verdict:
  `"resolved"`, `"organic"`, or `"pending"` for a token Apple has not
  registered yet, which is worth retrying with a fresh token on the next cold
  start. Never throws.

## 1.2.2 (2026-09-19)

### Added

- **`getLastDeepLink()`**: the most recent link seen by `handleDeepLink` or a
  delivered deferred deep link, as `{ url, receivedAt }` or null, persisted on
  the device so it can be read again after login or onboarding. Never throws.
- **`onDeferredDeepLink(url, match)`**: the link a customer clicked before
  they had the app, delivered at most once per install. Exact on Android
  (from the Play Install Referrer), probabilistic on iOS (same-network click
  within the last hour). `POST /v1/installs` returns it only when the link's
  scheme matches the app's configured URL scheme; `handleInstallReferrer`
  also feeds it. (REV-299)
- **`resolveDeepLink(url)`**: unwraps a link an email service provider
  rewrote through its own click-tracking domain back into the original
  app-scheme URL, so a Mailchimp/SendGrid click reaches your router intact.
  Never throws; returns the input unchanged on any failure.

### Changed

- **Deep links always record their attribution.** `handleDeepLink` reports
  every ordinary link, so its `link.*` attributes land on the customer with
  no `onImplicitPaywall` handler and no `deeplink_open` placement. A paywall
  still presents only when implicit placements are on and `deeplink_open`
  is configured; otherwise the report carries `resolve: false` and the
  server stores the link facts only. `/v1/config` is never fetched while
  implicit placements are off.

### Fixed

- **Preview resolutions match the `PlacementResolution` type.** The dashboard
  preview route sends no `status` and a null `revision`; the resolution
  handed to `onImplicitPaywall` now carries `status: "ok"` and `revision: 0`,
  the same as the native SDKs.

## 1.1.2 (2026-09-14)

### Added

- **On-device QR preview.** `handleDeepLink` recognises a dashboard QR/link
  preview URL and hands the draft paywall to `onImplicitPaywall` under
  `placement: "revnix_preview"` (`PREVIEW_PLACEMENT_KEY`); `RevnixPaywall`
  (classic or designed) disables the purchase tap for it, and no view/close/
  interaction is sent to analytics for that display. A host rendering
  `RevnixBlockPaywall` directly is not covered, because it takes no `placementKey`.

### Changed

- **Type-level break:** `ImplicitTrigger.placement` widens from
  `ImplicitPlacement` to `ImplicitPlacement | "revnix_preview"`, to carry the
  QR-preview trigger above. Code that switches exhaustively over
  `ImplicitPlacement` on `trigger.placement` needs a `"revnix_preview"` case
  (or a default) to keep compiling.

## 1.1.1 (2026-09-12)

### Added

- **Device attribute contract.** Every `resolvePlacement()` now carries the
  device facts (platform, OS version, app version, locale, currency,
  storefront country, model, install date, SDK version, sandbox, first open)
  in an `X-Revnix-Device` header. The server evaluates targeting rules and
  audiences against them on that request and stores them on the customer as
  reserved `device.*` attributes. In a browser the SDK detects platform, OS
  version and locale itself; pass the rest (and everything, under React
  Native) as `configure({ device: { … } })`, or `device: false` to send
  nothing. `installedAt` is persisted on first launch; `firstOpen` is true for
  that whole first session. Not sent for an ephemeral anonymous id. (REV-268)
- `DeviceFacts` type; `DEVICE_HEADER` and `encodeDeviceHeader` exports.
- **`handleInstallReferrer(referrer)`**: hand over the Android Play Store
  install referrer, verbatim, as the Play Install Referrer library returns it.
  The server reads its campaign parameters into the customer's `link.*`
  attributes, so a customer an ad won is credited to that channel instead of
  "Direct". Fill-only: a deep link opened since is never overwritten. Safe to
  call late or twice; a no-op for an empty string, a disposed client, or an
  ephemeral anonymous id. (REV-283)

### Changed

- `installMetadata` is superseded by `device` (both still feed the install
  report).

### Fixed

- **Photo backgrounds under a scrim rendered black on React Native.** A
  surface painted its gradient's first colour underneath the gradient as a
  fallback, and a scrim's transparent end showed that near-black sheet instead
  of the photo. The solid is now painted only when the gradient cannot be
  drawn: no gradient component passed, or a fill this build cannot parse.
  (REV-279)

## 1.1.0 (2026-09-05)

### Added

- `logPaywallEvent(event, viewId, options?)` reports one of the six paywall
  interactions (`selected`, `purchase_started`, `purchase_abandoned`,
  `purchase_failed`, `restore`, `error`), the rest of a display's life between
  `logPaywallShown` and `logPaywallClosed`. `RevnixPaywall` reports the four it
  observes itself; `onPurchase` may return a `PaywallPurchaseOutcome` so the
  purchase outcome is reported without being guessed. `RevnixPaywallPackage`
  gains an optional `productId`. (REV-263)
- `selectedStyle` and `visibility` on every block: a plan card can change its
  fill, border and text while its package is selected, and a block can be drawn
  only while selected or only while not. Canvas designs scale and centre,
  purchase buttons show pressed and loading states, image blocks load their
  URL. The render contract is a shared wire fixture walked by every SDK's
  suite. (REV-262)
- Customers can close a paywall: a design may mark a block with
  `action: "close"`, and the renderer draws its own close only when the design
  carries none. `onClose` is required for any close to be drawn.
  `logPaywallShown` now returns the view id and `logPaywallClosed` reports
  against it. (REV-252)
- Gradient fills render on every block type, not only `card`; scrims over a
  photo stay translucent. Render diagnostics via `onDiagnostic` /
  `client.reportRenderDiagnostic`. (REV-256)
- The style vocabulary the converted designs use: `basis`, `selfAlign`, and
  percentage strings for `height` / `top` / `right` / `bottom` / `left`.

### Fixed

- `getIdentity()` is secret-key only and now fails fast locally on a
  publishable key, like `identify()`. (REV-259)
- `backgroundBaseColor` collapses a gradient ground to its base colour, as the
  other SDKs already did. (REV-256)
- The background wire contract is pinned by a byte-identical fixture shared
  with revnix-app and every SDK. (REV-254)

## 1.0.0 (2026-08-29)

Stable release: designed paywalls render on device, backgrounds included.
Earlier history lives in the git log.
