import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  basePath: '/workbench',
  async redirects() {
    return [
      {
        source: "/workbench/:path*",
        destination: "/:path*",
        permanent: false,
      },
    ];
  },
  output: "standalone",
  typescript: {
    ignoreBuildErrors: true,
  },
  eslint: {
    ignoreDuringBuilds: true,
  },
  experimental: {
    cpus: 1,
    serverActions: {
      bodySizeLimit: "10mb",
    },
    optimizePackageImports: ["lucide-react"],
  },
};

export default nextConfig;
