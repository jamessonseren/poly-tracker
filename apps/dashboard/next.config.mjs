/** @type {import('next').NextConfig} */
const nextConfig = {
  // The dashboard reads a database on every request; nothing here is static.
  experimental: { serverActions: { bodySizeLimit: '4mb' } },
};
export default nextConfig;
