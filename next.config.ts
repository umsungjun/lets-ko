import type { NextConfig } from "next";
import createNextIntlPlugin from "next-intl/plugin";

const withNextIntl = createNextIntlPlugin("./i18n/request.ts");

const nextConfig: NextConfig = {
  headers: async () => [
    {
      source: "/:path*",
      headers: [
        { key: "X-Content-Type-Options", value: "nosniff" },
        // 개발 서버는 작업실 대시보드 iframe 에 띄우므로 다른 페이지 안에 넣는 것은 운영에서만 막는다
        ...(process.env.NODE_ENV === "production"
          ? [{ key: "X-Frame-Options", value: "SAMEORIGIN" }]
          : []),
        { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
      ],
    },
  ],
};

export default withNextIntl(nextConfig);
