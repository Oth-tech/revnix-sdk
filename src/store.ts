import type { Store } from "./types.js";

export interface StoreTransaction {
  store: Store;
  productId: string;
  /** Apple: transaction id · Google: purchaseToken. */
  transactionId: string;
  /** Apple: originalTransactionId · Google: purchaseToken. */
  token: string;
  /** Unix ms. */
  occurredAt?: number;
  /** Unix ms. */
  expiresAt?: number;
  /** Apple only: the StoreKit 2 JWS. */
  signedTransactionInfo?: string;
  /** Google only: already acknowledged in Play. */
  acknowledged?: boolean;
  /** Google only: purchase() answered with an earlier purchase Play reported
   *  as already owned, not a new charge. */
  alreadyOwned?: boolean;
}

export interface StoreAdapter {
  /** Resolves null when the customer cancelled or the purchase is pending.
   *  `replace`: Google only, replace the one active subscription instead of
   *  adding a second; rejects with code `replace_refused` when there are several or none. */
  purchase(
    productId: string,
    opts: { customerId: string; replace?: boolean }
  ): Promise<StoreTransaction | null>;
  restore(): Promise<StoreTransaction[]>;
  /** `consume`: Google only, consume instead of acknowledge. */
  finish(transactionId: string, consume?: boolean): Promise<void>;
  /** Transactions arriving outside purchase(): renewals, other devices, Ask
   *  to Buy, refunds. Returns an unsubscribe. */
  observe(onTransaction: (tx: StoreTransaction) => void): () => void;
}

let adapter: StoreAdapter | null = null;

/** Installs the store that `RevnixClient.purchase()` / `restore()` drive.
 *  `import "react-native-revnix/store"` calls this with the native bridge. */
export function setStoreAdapter(next: StoreAdapter | null): void {
  adapter = next;
}

export function getStoreAdapter(): StoreAdapter | null {
  return adapter;
}
