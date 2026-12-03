const convexUrl = process.env.NEXT_PUBLIC_CONVEX_URL?.trim();

function readConvexConfig() {
  if (!convexUrl) return { url: null, error: null };
  try {
    const url = new URL(convexUrl);
    if (!["http:", "https:"].includes(url.protocol) || url.username || url.password ||
      url.search || url.hash || url.pathname !== "/" || url.hostname.endsWith(".convex.site")) {
      throw new Error("Enter the Convex deployment URL in NEXT_PUBLIC_CONVEX_URL.");
    }
    return { url: convexUrl, error: null };
  } catch (error) {
    return {
      url: null,
      error: error instanceof Error ? error : new Error("Could not initialize Convex."),
    };
  }
}

export const convexConfig = readConvexConfig();
