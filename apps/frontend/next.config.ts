import type { NextConfig } from "next";

const backendOrigin = process.env.BETTER_AUTH_URL ?? "http://127.0.0.1:3001";

const config: NextConfig = {
  async rewrites() {
    const origin = new URL(backendOrigin).origin;
    return [
      { source: "/api/auth/:path*", destination: `${origin}/api/auth/:path*` },
      { source: "/api/v1/orgs/:path*", destination: `${origin}/api/v1/orgs/:path*` },
    ];
  },
};

export default config;
