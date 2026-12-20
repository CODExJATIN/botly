export const documentLimits = {
  pages: 120,
  extractedBytes: 2 * 1024 * 1024,
  expandedZipBytes: 24 * 1024 * 1024,
  zipEntries: 512,
  parseMs: 12000,
  webBytes: 512 * 1024,
  webPages: 8,
  redirects: 3,
  webRequestMs: 4500,
  crawlMs: 18000,
} as const;
