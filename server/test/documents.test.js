import { EventEmitter } from "node:events";
import { fetchPage } from "../src/modules/ingestion/website.js";
import { expect, it, vi } from "vitest";
import {
  pdfFixture,
  docxFixture,
  fixtureFetch,
} from "../benchmarks/datasets/phase8.mjs";
import {
  pdfSections,
  docxSections,
} from "../src/modules/ingestion/documents.js";
import {
  canonicalSite,
  collectWebsite,
  publicAddress,
} from "../src/modules/ingestion/website.js";
import { chunkSections } from "../src/modules/ingestion/chunking.js";

it("keeps original PDF page numbers through chunking", async () => {
  const rows = await pdfSections(pdfFixture());
  expect(rows.map((row) => row.location.page)).toEqual([1, 2]);
  const chunks = chunkSections(
    rows,
    "source",
    (text) => text.split(" ").length,
    80,
    8,
  );
  expect(chunks.map((row) => row.location.page)).toEqual([1, 2]);
  await expect(pdfSections(Buffer.from("bad"))).rejects.toMatchObject({
    code: "VALIDATION_ERROR",
  });
});
it("preserves Word headings and table column labels and rejects invalid document XML", async () => {
  const rows = await docxSections(docxFixture());
  expect(rows[0].headings).toEqual(["Pressure checks"]);
  expect(rows[0].content).toContain(
    "Code: D802 | Action: Close the south valve.",
  );
  await expect(docxSections(docxFixture("<document/>"))).rejects.toMatchObject({
    code: "VALIDATION_ERROR",
  });
});
it("collects explicit same-origin site and sitemap content with stable URLs", async () => {
  for (const [url, sitemap] of [
    ["https://manual.demo.org/startup", false],
    ["https://manual.demo.org/sitemap.xml", true],
  ]) {
    const rows = await collectWebsite(url, sitemap, fixtureFetch);
    expect(rows).toEqual([
      {
        title: "Startup",
        headings: ["Startup"],
        record: 0,
        content: "W901 identifies the pump controller.",
        location: { publicUrl: "https://manual.demo.org/startup" },
      },
    ]);
  }
});
it("rejects nonpublic addresses, disallowed pages, and external redirects before reading their content", async () => {
  for (const address of [
    "127.0.0.1",
    "10.0.0.1",
    "169.254.169.254",
    "::1",
    "::ffff:10.0.0.1",
    "fd00::1",
  ])
    expect(publicAddress(address)).toBe(false);
  expect(publicAddress("93.184.216.34")).toBe(true);
  for (const url of [
    "http://manual.demo.org",
    "https://localhost",
    "https://10.0.0.1",
    "https://manual.demo.org:81",
  ])
    expect(() => canonicalSite(url)).toThrow();
  const fetcher = vi.fn(fixtureFetch);
  await expect(
    collectWebsite("https://manual.demo.org/private", false, fetcher),
  ).rejects.toMatchObject({ code: "VALIDATION_ERROR" });
  expect(fetcher.mock.calls.map(([url]) => url.pathname)).toEqual([
    "/robots.txt",
  ]);
  await expect(
    collectWebsite("https://manual.demo.org/redirect", false, async (url) =>
      url.pathname === "/redirect"
        ? {
            status: 302,
            location: "https://different.demo.org/startup",
            mime: "",
            body: "",
          }
        : fixtureFetch(url),
    ),
  ).rejects.toMatchObject({ code: "VALIDATION_ERROR" });
});

it("pins the verified address and rejects unsafe or invalid website responses", async () => {
  const url = canonicalSite("https://manual.demo.org/startup");
  const signal = new AbortController().signal;
  const safe = async () => [{ address: "93.184.216.34", family: 4 }];
  function transport({
    status = 200,
    headers = {},
    bytes = Buffer.from("verified"),
    fault,
    systemFault,
  } = {}) {
    return vi.fn((expected, options, respond) => {
      expect(expected).toEqual(url);
      expect(options.agent).toBe(false);
      expect(options.headers["Accept-Encoding"]).toBe("identity");
      options.lookup(url.hostname, { all: true }, (error, addresses) => {
        expect(error).toBeNull();
        expect(addresses).toEqual([{ address: "93.184.216.34", family: 4 }]);
      });
      options.lookup(url.hostname, {}, (error, address, family) => {
        expect(error).toBeNull();
        expect(address).toBe("93.184.216.34");
        expect(family).toBe(4);
      });
      const socket = new EventEmitter();
      socket.end = () => {
        if (systemFault) return socket.emit("error", Error("fixture"));
        const response = Object.assign(new EventEmitter(), {
          statusCode: status,
          headers,
          destroy() {},
        });
        respond(response);
        if (fault === "aborted") return response.emit("aborted");
        if (fault === "error") return response.emit("error", Error("fixture"));
        response.emit("data", bytes);
        response.emit("end");
      };
      return socket;
    });
  }
  await expect(
    fetchPage(
      url,
      signal,
      safe,
      transport({ headers: { "content-type": "text/html; charset=utf-8" } }),
    ),
  ).resolves.toMatchObject({
    status: 200,
    mime: "text/html",
    body: "verified",
  });
  await expect(
    fetchPage(
      url,
      signal,
      safe,
      transport({ status: 302, headers: { location: "/other" } }),
    ),
  ).resolves.toMatchObject({ status: 302, location: "/other", body: "" });
  for (const input of [
    { headers: { "content-encoding": "gzip" } },
    { headers: { "content-length": "600000" } },
    { bytes: Buffer.alloc(600000) },
  ])
    await expect(
      fetchPage(url, signal, safe, transport(input)),
    ).rejects.toMatchObject({ code: "TOO_LARGE" });
  for (const input of [
    { fault: "aborted" },
    { fault: "error" },
    { systemFault: true },
  ])
    await expect(
      fetchPage(url, signal, safe, transport(input)),
    ).rejects.toMatchObject({ code: "DEPENDENCY_UNAVAILABLE" });
  await expect(
    fetchPage(url, signal, safe, transport({ bytes: Buffer.from([255]) })),
  ).rejects.toMatchObject({ code: "VALIDATION_ERROR" });
  const denied = transport();
  await expect(
    fetchPage(
      url,
      signal,
      async () => [{ address: "10.0.0.1", family: 4 }],
      denied,
    ),
  ).rejects.toMatchObject({ code: "VALIDATION_ERROR" });
  await expect(
    fetchPage(
      url,
      signal,
      async () => {
        throw Error("unavailable");
      },
      denied,
    ),
  ).rejects.toMatchObject({ code: "DEPENDENCY_UNAVAILABLE" });
  expect(denied).not.toHaveBeenCalled();
});

it("enforces website metadata, retry and response bounds for both import types", async () => {
  const start = "https://manual.demo.org";
  const response = (status, mime = "text/html", body = "") => ({
    status,
    mime,
    body,
  });
  const website = (reply) => async (url) =>
    url.pathname === "/startup" ? reply : fixtureFetch(url);
  for (const scenario of [404, 410]) {
    const missingRobots = (url) =>
      url.pathname === "/robots.txt" ? response(scenario) : fixtureFetch(url);
    await expect(
      collectWebsite(start + "/startup", false, missingRobots),
    ).resolves.toHaveLength(1);
  }
  await expect(
    collectWebsite(start + "/startup", false, async () => response(503)),
  ).rejects.toMatchObject({ code: "DEPENDENCY_UNAVAILABLE" });
  await expect(
    collectWebsite(start + "/startup", false, async () => response(403)),
  ).rejects.toMatchObject({ code: "VALIDATION_ERROR" });
  await expect(
    collectWebsite(start + "/startup", false, website(response(429))),
  ).rejects.toMatchObject({ code: "DEPENDENCY_UNAVAILABLE" });
  await expect(
    collectWebsite(
      start + "/startup",
      false,
      website(response(200, "text/plain")),
    ),
  ).rejects.toMatchObject({ code: "VALIDATION_ERROR" });
  await expect(
    collectWebsite(
      start + "/startup",
      false,
      website(response(200, "text/html", "<p></p>")),
    ),
  ).rejects.toMatchObject({ code: "VALIDATION_ERROR" });
  await expect(
    collectWebsite(start + "/startup", false, website(response(302))),
  ).rejects.toMatchObject({ code: "VALIDATION_ERROR" });
  await expect(
    collectWebsite(
      start + "/startup",
      false,
      website({ ...response(302), location: "/startup" }),
    ),
  ).rejects.toMatchObject({ code: "VALIDATION_ERROR" });
  for (const xml of [
    "<urlset></urlset>",
    "<sitemapindex/>",
    "<urlset><url><loc>https://other.demo.org/start</loc></url></urlset>",
  ]) {
    const change = (url) =>
      url.pathname === "/sitemap.xml"
        ? response(200, "application/xml", xml)
        : fixtureFetch(url);
    await expect(
      collectWebsite(start + "/sitemap.xml", true, change),
    ).rejects.toMatchObject({ code: "VALIDATION_ERROR" });
  }
  const xml =
    "<urlset>" +
    Array.from(
      { length: 9 },
      (_, i) => `<url><loc>${start}/page-${i}</loc></url>`,
    ).join("") +
    "</urlset>";
  const large = (url) =>
    url.pathname === "/sitemap.xml"
      ? response(200, "application/xml", xml)
      : fixtureFetch(url);
  await expect(
    collectWebsite(start + "/sitemap.xml", true, large),
  ).rejects.toMatchObject({ code: "TOO_LARGE" });
  const table =
    "<main><h1>Valve map</h1><table><tr><th>Code</th><th>Action</th></tr><tr><td>V6</td><td>Check outlet.</td></tr></table></main>";
  const rows = await collectWebsite(
    start + "/startup",
    false,
    website(response(200, "text/html", table)),
  );
  expect(rows[0].content).toBe("Code: V6 | Action: Check outlet.");
});
