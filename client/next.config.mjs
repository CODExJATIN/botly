import createMDX from "@next/mdx";

const api = process.env.BOTLY_API_ORIGIN || "http://127.0.0.1:8001";
export default createMDX()({
  async rewrites() {
    return ["frontend-api", "bot-api"].map((prefix) => ({
      source: `/${prefix}/:path*`,
      destination: `${api}/${prefix}/:path*`,
    }));
  },
});
