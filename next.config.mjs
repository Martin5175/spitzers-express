/** @type {import('next').NextConfig} */
const nextConfig = {
  experimental: { serverActions: { bodySizeLimit: "25mb" } },
  // The client portal serves the API guide from docs/api.md
  outputFileTracingIncludes: { "/api/portal/guide": ["./docs/api.md"] },
};
export default nextConfig;
