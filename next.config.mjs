/** @type {import('next').NextConfig} */
const nextConfig = {
  reactStrictMode: true,
  env: {
    CAREERS_BUILD_CONTEXT: process.env.CONTEXT?.trim() || '',
    AI_EARN_OPERATIONS_BUILD_CONTEXT: process.env.CONTEXT?.trim() || '',
  },
};
export default nextConfig;
