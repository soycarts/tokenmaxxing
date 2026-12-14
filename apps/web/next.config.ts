import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // content/*.md (legal docs, the agent skill) is read with fs by pages and route handlers
  // including multi-segment /md/[...path].
  outputFileTracingIncludes: { "/**/*": ["./content/**/*"] },
  // The skill is published at both spellings; the folder can only exist once on macOS.
  async rewrites() {
    return [{ source: "/SKILL.md", destination: "/skill.md" }];
  },
  // Default response headers on site routes. /embed/* stays framable (frame-ancestors *);
  // /badge/* and /card/* set their own strict SVG Content-Security-Policy.
  async headers() {
    return [
      {
        source: "/((?!embed/|badge/|card/).*)",
        headers: [
          { key: "X-Frame-Options", value: "DENY" },
          { key: "Content-Security-Policy", value: "frame-ancestors 'none'" },
          { key: "X-Content-Type-Options", value: "nosniff" },
          { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
        ],
      },
    ];
  },
};

export default nextConfig;
