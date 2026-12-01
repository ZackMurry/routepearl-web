import type { NextConfig } from "next";

// ROUTEPEARL_DEPLOY=1 (set by deploy/laptop/install.ps1) builds even with the type and lint errors that are
// already on main, so the demo can run as a production build. Normal builds still check everything.
const deploy = process.env.ROUTEPEARL_DEPLOY === "1";

const nextConfig: NextConfig = {
  // Pin the project root: a stray package-lock.json higher up (e.g. in the user folder) otherwise makes
  // Turbopack treat that folder as the root and scan all of it.
  turbopack: { root: __dirname },
  outputFileTracingRoot: __dirname,
  typescript: { ignoreBuildErrors: deploy },
  eslint: { ignoreDuringBuilds: deploy },
};

export default nextConfig;
