/** @type {import('next').NextConfig} */
const nextConfig = { reactStrictMode: true, env: { CAREERS_BUILD_CONTEXT: process.env.CONTEXT || '' } };
export default nextConfig;
