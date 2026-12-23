/** @type {import('next').NextConfig} */
const nextConfig = {
  experimental: { serverActions: { bodySizeLimit: "25mb" } },
  // The client portal serves the API guide from docs/api.md
  // Invoice PDFs need their fonts and the logo
  outputFileTracingIncludes: {
    "/api/portal/guide": ["./docs/api.md"],
    "/api/invoice": ["./lib/fonts/*.ttf", "./public/logo.png"],
    "/api/cron/invoices": ["./lib/fonts/*.ttf", "./public/logo.png"],
  },
};
export default nextConfig;
