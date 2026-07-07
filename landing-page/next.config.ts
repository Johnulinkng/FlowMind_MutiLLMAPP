import type { NextConfig } from "next";

const isProduction = process.env.NODE_ENV === "production";

const nextConfig: NextConfig = {
  output: "standalone",
  assetPrefix: isProduction ? "/landing_assets" : undefined,
  devIndicators: false,
};

export default nextConfig;
