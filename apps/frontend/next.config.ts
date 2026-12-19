import type { NextConfig } from "next";

const backendOrigin = process.env.BETTER_AUTH_URL ?? "http://127.0.0.1:3001";

const config: NextConfig = {
  poweredByHeader: false,
  // Collection draft requests can run up to the backend's 90-second upstream deadline.
  experimental: { proxyTimeout: 100_000, inlineCss: true },
  async headers() {
    return [{ source: "/:path*", headers: [
      { key: "Content-Security-Policy", value: "frame-ancestors 'none'; object-src 'none'; base-uri 'self'" },
      { key: "X-Frame-Options", value: "DENY" },
      { key: "X-Content-Type-Options", value: "nosniff" },
      { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
      { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=()" },
      ...(new URL(backendOrigin).protocol === "https:" ? [
        { key: "Strict-Transport-Security", value: "max-age=31536000" },
      ] : []),
    ] }];
  },
  async rewrites() {
    const origin = new URL(backendOrigin).origin;
    return [
      { source: "/api/auth/:path*", destination: `${origin}/api/auth/:path*` },
      { source: "/api/v1/orgs/:path*", destination: `${origin}/api/v1/orgs/:path*` },
    ];
  },
};

export default config;
