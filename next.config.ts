import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  env: { NEXT_PUBLIC_BUILD_TIME: new Date().toISOString() },
  async headers() {
    // The dashboard is live data; a cached HTML shell would show yesterday's
    // gates. Force revalidation for the page and the API routes.
    return [
      { source: "/", headers: [{ key: "Cache-Control", value: "no-store, must-revalidate" }] },
      { source: "/api/(.*)", headers: [{ key: "Cache-Control", value: "no-store, must-revalidate" }] },
    ];
  },
};

export default nextConfig;
