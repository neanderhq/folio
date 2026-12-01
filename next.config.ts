import type { NextConfig } from "next";
const config: NextConfig = {
  output: "standalone",
  outputFileTracingRoot: process.cwd(),
  allowedDevOrigins: ["**.preview.neander.ai", "**.preview-staging.neander.ai"],
};
export default config;
