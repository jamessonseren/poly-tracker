/** @type {import('next').NextConfig} */
const nextConfig = {
  // The dashboard reads a database on every request; nothing here is static.
  experimental: { serverActions: { bodySizeLimit: '4mb' } },
  // PGlite ships WASM; keep it external so Next does not try to bundle it.
  serverExternalPackages: ['@electric-sql/pglite', 'pg'],
};
export default nextConfig;
