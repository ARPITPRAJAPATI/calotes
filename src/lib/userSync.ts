// In-memory deduplication cache for /api/user/sync
// Prevents duplicate parallel requests when CartContext and WishlistContext mount simultaneously.

let inFlightSyncPromise: Promise<{ cart: any[]; wishlist: any[] }> | null = null;
let lastSyncTimestamp = 0;
let cachedData: { cart: any[]; wishlist: any[] } | null = null;

export async function fetchUserSyncData(): Promise<{ cart: any[]; wishlist: any[] }> {
  const now = Date.now();

  // If data was fetched less than 3 seconds ago, return cached response
  if (cachedData && now - lastSyncTimestamp < 3000) {
    return cachedData;
  }

  // If a request is already in-flight, reuse the same active promise (deduplication)
  if (inFlightSyncPromise) {
    return inFlightSyncPromise;
  }

  inFlightSyncPromise = fetch('/api/user/sync')
    .then(async (res) => {
      if (!res.ok) return { cart: [], wishlist: [] };
      const data = await res.json();
      cachedData = data;
      lastSyncTimestamp = Date.now();
      return data;
    })
    .catch((err) => {
      console.warn('[USER_SYNC] Fetch warning:', err);
      return { cart: [], wishlist: [] };
    })
    .finally(() => {
      inFlightSyncPromise = null;
    });

  return inFlightSyncPromise;
}
