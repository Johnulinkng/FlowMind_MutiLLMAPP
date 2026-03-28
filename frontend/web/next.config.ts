import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  output: "standalone",
  experimental: {
    // Allow SSE streams longer than the default 30s Edge limit
    serverActions: {
      bodySizeLimit: "10mb",
    },
  },
};

export default nextConfig;
