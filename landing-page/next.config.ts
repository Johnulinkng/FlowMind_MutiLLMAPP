import type { NextConfig } from "next";

const isProduction = process.env.NODE_ENV === "production";

const nextConfig: NextConfig = {
  output: "standalone",
  // assetPrefix removed because Caddy handles root /_next/static without rewrite
  devIndicators: false,
  async redirects() {
    const appOrigin = (process.env.NEXT_PUBLIC_FLOWMIND_APP_URL || "https://www.flowmind.love").replace(/\/+$/, "");
    return [
      {
        source: "/login",
        destination: `${appOrigin}/login?next=/workbench`,
        permanent: false,
      },
      {
        source: "/workbench",
        destination: `${appOrigin}/workbench`,
        permanent: false,
      },
    ];
  },
};

export default nextConfig;
