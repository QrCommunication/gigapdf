import type { NextConfig } from "next";
import createNextIntlPlugin from "next-intl/plugin";
import path from "path";
import { ADMIN_BASE_PATH } from "./src/lib/base-path";
import { ADMIN_SECURITY_HEADER_RULES } from "./src/lib/security-headers";

const withNextIntl = createNextIntlPlugin("./src/i18n/request.ts");

const nextConfig: NextConfig = {
  reactStrictMode: true,
  poweredByHeader: false,
  transpilePackages: ["@giga-pdf/ui", "@giga-pdf/types", "@giga-pdf/api"],
  output: "standalone",
  outputFileTracingRoot: path.join(__dirname, "../../"),
  basePath: ADMIN_BASE_PATH,
  experimental: {
    optimizePackageImports: ["@giga-pdf/ui"],
  },
  env: {
    NEXT_PUBLIC_API_URL: process.env.NEXT_PUBLIC_API_URL,
    NEXT_PUBLIC_WS_URL: process.env.NEXT_PUBLIC_WS_URL,
    NEXT_PUBLIC_ADMIN_URL: process.env.NEXT_PUBLIC_ADMIN_URL,
  },
  async headers() {
    return ADMIN_SECURITY_HEADER_RULES;
  },
};

export default withNextIntl(nextConfig);
