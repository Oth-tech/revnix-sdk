import * as React from "react";
import {
  ActivityIndicator,
  Linking,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from "react-native";

import type {
  CancelReason,
  CustomerEntitlements,
  Entitlement,
  PlacementPaywall,
  PlacementResolution,
} from "../types.js";
import {
  cancelEventName,
  manageSubscriptionsUrl,
  type RevnixClient,
} from "../client.js";
import {
  DEFAULT_PAYWALL_THEME,
  RevnixPaywall,
  type RevnixPaywallPackage,
  type RevnixPaywallProps,
  type RevnixPaywallTheme,
} from "./RevnixPaywall.js";

export async function showManageSubscriptions(
  androidPackage?: string,
  sku?: string
): Promise<boolean> {
  const url = manageSubscriptionsUrl(Platform.OS, androidPackage, sku);
  if (!url) return false;
  try {
    await Linking.openURL(url);
    return true;
  } catch {
    return false;
  }
}

export interface RevnixCustomerCenterProps
  extends Pick<
    RevnixPaywallProps,
    "gradient" | "blur" | "fontFamilyMap" | "locale" | "theme" | "style"
  > {
  client: RevnixClient;
  onClose: () => void;
  packages: (resolution: PlacementResolution) => RevnixPaywallPackage[];
  onRestore?: () => Promise<number>;
  androidPackage?: string;
}

type Screen =
  | { kind: "main" }
  | { kind: "reasons"; reasons: CancelReason[] }
  | {
      kind: "offer";
      reason: CancelReason;
      resolution: PlacementResolution;
      paywall: PlacementPaywall;
    }
  | { kind: "saved" };

export function RevnixCustomerCenter(props: RevnixCustomerCenterProps) {
  const { client, onClose, androidPackage } = props;
  const theme: RevnixPaywallTheme = { ...DEFAULT_PAYWALL_THEME, ...props.theme };
  const [screen, setScreen] = React.useState<Screen>({ kind: "main" });
  const [account, setAccount] = React.useState<
    { active: Entitlement[]; cursor: number } | "failed" | null
  >(null);
  const [notice, setNotice] = React.useState<string | null>(null);
  const [busy, setBusy] = React.useState(false);
  const alive = React.useRef(true);
  const left = React.useRef(false);
  const picked = React.useRef(false);
  const starting = React.useRef(false);
  const purchasing = React.useRef(false);
  React.useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);

  const showRead = React.useCallback(
    (read: Promise<CustomerEntitlements>) =>
      read
        .then(
          (result) => ({
            active: result.entitlements.filter((e) => e.isActive),
            cursor: result.cursor,
          }),
          () => "failed" as const
        )
        .then((next) => {
          if (alive.current) setAccount(next);
        }),
    []
  );
  React.useEffect(() => {
    void showRead(client.getEntitlements());
  }, [client, showRead]);

  React.useEffect(() => {
    if (!notice) return;
    const timer = setTimeout(() => setNotice(null), 3000);
    return () => clearTimeout(timer);
  }, [notice]);

  const restore = async () => {
    setBusy(true);
    try {
      const restored = await (props.onRestore ?? (() => client.restore()))();
      if (!alive.current) return;
      setNotice(restored > 0 ? "Purchases restored." : "Nothing to restore.");
      if (restored > 0) {
        const cursor = account && account !== "failed" ? account.cursor : 0;
        await showRead(client.waitForEntitlements(cursor + 1));
      }
    } catch {
      if (!alive.current) return;
      setNotice("Could not restore purchases.");
    } finally {
      setBusy(false);
    }
  };

  const leave = (reason: CancelReason) => {
    if (left.current || !alive.current) return;
    left.current = true;
    void client.track(cancelEventName("left", reason.id));
    void showManageSubscriptions(androidPackage).then(() => {
      if (alive.current) onClose();
    });
  };

  const startCancel = async () => {
    if (starting.current) return;
    starting.current = true;
    void client.track(cancelEventName("started"));
    setBusy(true);
    const reasons = await client.cancelReasons();
    if (!alive.current) return;
    setBusy(false);
    if (reasons.length > 0) {
      starting.current = false;
      setScreen({ kind: "reasons", reasons });
      return;
    }
    await showManageSubscriptions(androidPackage);
    if (alive.current) onClose();
  };

  const pickReason = async (reason: CancelReason) => {
    if (picked.current) return;
    picked.current = true;
    setBusy(true);
    void client.track(cancelEventName("reason", reason.id));
    if (!reason.placementKey) {
      leave(reason);
      return;
    }
    const resolution = await client
      .resolvePlacement(reason.placementKey)
      .catch(() => null);
    if (!alive.current) return;
    setBusy(false);
    if (resolution?.paywall) {
      setScreen({ kind: "offer", reason, resolution, paywall: resolution.paywall });
    } else {
      leave(reason);
    }
  };

  const offer = screen.kind === "offer" ? screen : null;
  const offerClient = React.useMemo(
    () =>
      offer && {
        logPaywallShown: client.logPaywallShown.bind(client),
        logPaywallClosed: client.logPaywallClosed.bind(client),
        logPaywallEvent: client.logPaywallEvent.bind(client),
        reportRenderDiagnostic: client.reportRenderDiagnostic.bind(client),
        restore: client.restore.bind(client),
        purchase: async (
          productId: string,
          options?: Parameters<RevnixClient["purchase"]>[1]
        ) => {
          purchasing.current = true;
          try {
            const result = await client.purchase(productId, { ...options, replace: true });
            if (result) {
              void client.track(cancelEventName("saved", offer.reason.id));
              if (alive.current) setScreen({ kind: "saved" });
            }
            return result;
          } catch (err) {
            if ((err as { code?: unknown } | null)?.code === "replace_refused") {
              leave(offer.reason);
            }
            throw err;
          } finally {
            purchasing.current = false;
          }
        },
      },
    [client, offer]
  );

  if (offer && offerClient) {
    const { reason, resolution, paywall } = offer;
    return (
      <RevnixPaywall
        config={paywall.config}
        packages={props.packages(resolution)}
        client={offerClient}
        placementKey={resolution.placementKey}
        paywallId={paywall.paywallId}
        onClose={() => {
          if (!purchasing.current) leave(reason);
        }}
        gradient={props.gradient}
        blur={props.blur}
        fontFamilyMap={props.fontFamilyMap}
        locale={props.locale}
        theme={props.theme}
        style={props.style}
      />
    );
  }

  const button = (label: string, onPress: () => void, key = label) => (
    <Pressable
      key={key}
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ disabled: busy }}
      disabled={busy}
      onPress={onPress}
      style={[styles.button, { borderColor: theme.border }]}
    >
      <Text style={[styles.buttonLabel, { color: theme.textPrimary }]}>{label}</Text>
    </Pressable>
  );

  const title = (text: string) => (
    <Text accessibilityRole="header" style={[styles.title, { color: theme.textPrimary }]}>
      {text}
    </Text>
  );

  const canCancel =
    account !== null &&
    account !== "failed" &&
    account.active.some((e) =>
      e.sources.some((s) => s.kind === "subscription" && s.isActive)
    );

  return (
    <View style={[styles.root, { backgroundColor: theme.background }, props.style]}>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel="Close"
        onPress={onClose}
        style={styles.close}
      >
        <Text style={[styles.closeGlyph, { color: theme.textPrimary }]}>×</Text>
      </Pressable>
      <ScrollView contentContainerStyle={styles.content}>
        {screen.kind === "main" ? (
          <>
            {title("Your subscription")}
            {account === null ? (
              <ActivityIndicator color={theme.textSecondary} />
            ) : account === "failed" ? (
              <Text style={[styles.body, { color: theme.textSecondary }]}>
                Could not load your subscription. Try again later.
              </Text>
            ) : account.active.length === 0 ? (
              <Text style={[styles.body, { color: theme.textSecondary }]}>
                You have no active subscription.
              </Text>
            ) : (
              account.active.map((e) => (
                <View key={e.entitlementId} style={styles.row}>
                  <Text style={[styles.body, { color: theme.textPrimary }]}>
                    {e.entitlementId}
                  </Text>
                  <Text style={[styles.body, { color: theme.textSecondary }]}>
                    {e.expiresAt
                      ? `Active until ${new Date(e.expiresAt).toLocaleDateString()}`
                      : "Active"}
                  </Text>
                </View>
              ))
            )}
            {button("Restore purchases", () => void restore())}
            {canCancel ? button("Cancel subscription", () => void startCancel()) : null}
            {notice ? (
              <Text
                accessibilityLiveRegion="polite"
                style={[styles.body, { color: theme.textSecondary }]}
              >
                {notice}
              </Text>
            ) : null}
          </>
        ) : screen.kind === "reasons" ? (
          <>
            {title("Why do you want to cancel?")}
            {screen.reasons.map((reason) =>
              button(reason.label, () => void pickReason(reason), reason.id)
            )}
            {button("Back", () => setScreen({ kind: "main" }))}
          </>
        ) : (
          <>
            {title("Thanks for staying.")}
            {button("Done", onClose)}
          </>
        )}
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1 },
  close: {
    alignSelf: "flex-end",
    minWidth: 44,
    minHeight: 44,
    alignItems: "center",
    justifyContent: "center",
  },
  closeGlyph: { fontSize: 24 },
  content: { padding: 20, gap: 12 },
  title: { fontSize: 22, fontWeight: "600", marginBottom: 8 },
  body: { fontSize: 15 },
  row: { gap: 2, marginBottom: 4 },
  button: {
    minHeight: 44,
    borderWidth: 1,
    borderRadius: 10,
    paddingHorizontal: 16,
    paddingVertical: 10,
    alignItems: "center",
    justifyContent: "center",
  },
  buttonLabel: { fontSize: 16, fontWeight: "500" },
});
