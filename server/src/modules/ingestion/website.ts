import { lookup } from "node:dns/promises";
import type { LookupAddress } from "node:dns";
import { request } from "node:https";
import ipaddr from "ipaddr.js";
import { parse, type DefaultTreeAdapterTypes } from "parse5";
import { SaxesParser } from "saxes";
import { AppError } from "../../shared/errors.js";
import { documentLimits as limits } from "./document-limits.js";
import { normalize, type Section } from "./parsing.js";

const invalid = (message: string) => new AppError("VALIDATION_ERROR", message);
export function publicAddress(address: string) {
  try {
    return ipaddr.process(address).range() === "unicast";
  } catch {
    return false;
  }
}
export function canonicalSite(value: string) {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw invalid("Enter a valid public HTTPS URL");
  }
  if (
    url.protocol !== "https:" ||
    url.port ||
    url.username ||
    url.password ||
    url.search ||
    !/^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z][a-z0-9-]{1,62}$/i.test(
      url.hostname,
    ) ||
    /\.(?:localhost|local|internal|invalid|test|example|onion)$/i.test(
      url.hostname,
    )
  ) {
    throw invalid(
      "Use a public HTTPS hostname without credentials or query parameters",
    );
  }
  url.hash = "";
  if (url.href.length > 2048) throw invalid("Website address is too long");
  return url;
}

type Http = { status: number; location?: string; mime: string; body: string };
type FetchPage = (url: URL, signal: AbortSignal) => Promise<Http>;
const transient = () =>
  new AppError("DEPENDENCY_UNAVAILABLE", "Website could not be reached");
const timeout = (parent: AbortSignal) =>
  AbortSignal.any([parent, AbortSignal.timeout(limits.webRequestMs)]);
export async function fetchPage(
  url: URL,
  parent: AbortSignal,
  resolveAddresses: (hostname: string) => Promise<LookupAddress[]> = (
    hostname,
  ) => lookup(hostname, { all: true }),
  open = request,
): Promise<Http> {
  const signal = timeout(parent);
  const addresses = await new Promise<LookupAddress[]>((resolve, reject) => {
    function cancel() {
      reject(transient());
    }
    signal.addEventListener("abort", cancel, { once: true });
    resolveAddresses(url.hostname)
      .then(resolve, () => reject(transient()))
      .finally(() => signal.removeEventListener("abort", cancel));
  });
  if (
    !Array.isArray(addresses) ||
    !addresses.length ||
    addresses.some((a) => !publicAddress(a.address))
  )
    throw invalid("Website resolved to a denied network address");
  const { address, family } = addresses[0];
  signal.throwIfAborted();
  return new Promise((resolve, reject) => {
    const connection = open(
      url,
      {
        signal,
        family,
        agent: false,
        headers: {
          "User-Agent": "BotlyKnowledge/1.0",
          Accept: "text/html, application/xml, text/plain",
          "Accept-Encoding": "identity",
        },
        lookup: (_hostname, opts, done) => {
          if (opts.all) done(null, [{ address, family }]);
          else done(null, address, family);
        },
      },
      (response) => {
        const status = response.statusCode ?? 0;
        const location = response.headers.location;
        const mime =
          response.headers["content-type"]
            ?.split(";")[0]
            .trim()
            .toLowerCase() ?? "";
        if (status !== 200) {
          response.destroy();
          resolve({ status, location, mime, body: "" });
          return;
        }
        if (
          (response.headers["content-encoding"] ?? "identity") !== "identity" ||
          Number(response.headers["content-length"]) > limits.webBytes
        ) {
          response.destroy();
          reject(
            new AppError(
              "TOO_LARGE",
              "Website response exceeds its supported limits",
            ),
          );
          return;
        }
        const rows: Buffer[] = [];
        let size = 0;
        response.on("data", (chunk: Buffer) => {
          size += chunk.length;
          if (size > limits.webBytes) {
            response.destroy();
            reject(new AppError("TOO_LARGE", "Website response is too large"));
          } else rows.push(chunk);
        });
        response.on("aborted", () => reject(transient()));
        response.on("error", () => reject(transient()));
        response.on("end", () => {
          try {
            const body = new TextDecoder("utf-8", { fatal: true }).decode(
              Buffer.concat(rows, size),
            );
            resolve({ status, location, mime, body });
          } catch {
            reject(invalid("Website must provide valid UTF-8 text"));
          }
        });
      },
    );
    connection.on("error", () => reject(transient()));
    connection.end();
  });
}

function robotsRules(raw: string) {
  const groups: {
    users: string[];
    rules: { allow: boolean; path: string }[];
  }[] = [];
  let current: (typeof groups)[number] | undefined;
  for (const line of raw.split(/\r?\n/)) {
    const match = /^\s*(user-agent|allow|disallow)\s*:\s*([^#]*)/i.exec(line);
    if (!match || !match[2].trim()) continue;
    const field = match[1].toLowerCase();
    const data = match[2].trim();
    if (field === "user-agent") {
      if (!current || current.rules.length) {
        current = { users: [], rules: [] };
        groups.push(current);
      }
      current.users.push(data.toLowerCase());
    } else if (current)
      current.rules.push({ allow: field === "allow", path: data });
  }
  const names = groups
    .flatMap((group) => group.users)
    .filter((name) => name !== "*" && "botlyknowledge".startsWith(name));
  const selected = names.sort((a, b) => b.length - a.length)[0] ?? "*";
  const rules = groups
    .filter((group) => group.users.includes(selected))
    .flatMap((group) => group.rules);
  return (url: URL) => {
    const matching = rules
      .filter((rule) => {
        if (rule.path.length > 1024) return false;
        const anchor = rule.path.endsWith("$");
        const segments = (anchor ? rule.path.slice(0, -1) : rule.path).split(
          "*",
        );
        const prefix = segments.shift()!;
        if (!url.pathname.startsWith(prefix)) return false;
        if (!segments.length) return !anchor || url.pathname === prefix;
        const suffix = anchor ? segments.pop()! : "";
        if (anchor && !url.pathname.endsWith(suffix)) return false;
        const end = url.pathname.length - suffix.length;
        let position = prefix.length;
        for (const part of segments) {
          const next = url.pathname.indexOf(part, position);
          if (next < 0 || next + part.length > end) return false;
          position = next + part.length;
        }
        return position <= end;
      })
      .sort(
        (a, b) =>
          b.path.length - a.path.length || Number(b.allow) - Number(a.allow),
      );
    return matching[0]?.allow ?? true;
  };
}

type Node = DefaultTreeAdapterTypes.Node;
const omitted = new Set([
  "script",
  "style",
  "nav",
  "header",
  "footer",
  "aside",
  "template",
  "noscript",
  "svg",
  "form",
  "iframe",
]);
const tag = (node: Node) => ("tagName" in node ? node.tagName : "");
const children = (node: Node): Node[] =>
  "childNodes" in node ? node.childNodes : [];
function content(node: Node): string {
  if (omitted.has(tag(node))) return "";
  if ("value" in node && node.nodeName === "#text") return node.value;
  return children(node).map(content).join("");
}
function elements(node: Node, names: Set<string>): Node[] {
  if (omitted.has(tag(node))) return [];
  return names.has(tag(node))
    ? [node]
    : children(node).flatMap((child) => elements(child, names));
}
function htmlSections(html: string, page: URL): Section[] {
  const tree = parse(html, { scriptingEnabled: false });
  const title =
    normalize(content(elements(tree, new Set(["title"]))[0] ?? tree)).slice(
      0,
      200,
    ) || page.hostname;
  const roots = elements(tree, new Set(["main", "article"]));
  const headings: string[] = [];
  const sections: Section[] = [];
  let body: string[] = [];
  const flush = () => {
    const value = normalize(body.join("\n"));
    if (value)
      sections.push({
        title: headings.filter(Boolean).join(" / ") || title,
        headings: headings.filter(Boolean),
        record: sections.length,
        content: value,
        location: { publicUrl: page.href },
      });
    body = [];
  };
  function visit(node: Node) {
    const name = tag(node);
    if (omitted.has(name)) return;
    if (/^h[1-6]$/.test(name)) {
      flush();
      headings.length = Number(name[1]);
      headings[headings.length - 1] = normalize(content(node)).slice(0, 200);
      return;
    }
    if (name === "table") {
      const rows = elements(node, new Set(["tr"])).map((row) =>
        elements(row, new Set(["th", "td"])).map((cell) =>
          normalize(content(cell)),
        ),
      );
      const header = rows.shift();
      if (header) {
        if (!rows.length) body.push(header.join(" | "));
        else
          for (const row of rows)
            body.push(
              row
                .map((cell, i) => (header[i] ? header[i] + ": " + cell : cell))
                .join(" | "),
            );
      }
      return;
    }
    if (
      ["p", "li", "blockquote", "pre"].includes(name) ||
      node.nodeName === "#text"
    ) {
      const text = normalize(content(node));
      if (text) body.push(text);
      return;
    }
    for (const child of children(node)) visit(child);
  }
  for (const root of roots.length ? roots : elements(tree, new Set(["body"])))
    visit(root);
  flush();
  return sections;
}

function sitemapUrls(xml: string, origin: string) {
  const parser = new SaxesParser({ xmlns: true });
  const urls = new Map<string, URL>();
  let depth = 0;
  let loc = false;
  let text = "";
  parser.on("doctype", () => {
    throw invalid("Sitemap XML declarations are unsupported");
  });
  parser.on("opentag", (element) => {
    depth++;
    if (depth === 1 && element.local !== "urlset")
      throw invalid("Use a sitemap URL set");
    if (depth === 3 && element.local === "loc") {
      loc = true;
      text = "";
    }
  });
  parser.on("text", (data) => {
    if (loc) text += data;
  });
  parser.on("closetag", () => {
    if (depth === 3 && loc) {
      loc = false;
      const url = canonicalSite(text.trim());
      if (url.origin !== origin)
        throw invalid("Sitemap pages must share the sitemap origin");
      urls.set(url.href, url);
      if (urls.size > limits.webPages)
        throw new AppError(
          "TOO_LARGE",
          "Sitemap has too many pages for one import",
        );
    }
    depth--;
  });
  try {
    parser.write(xml).close();
  } catch (error) {
    throw error instanceof AppError ? error : invalid("Malformed sitemap");
  }
  if (!urls.size) throw invalid("Sitemap has no eligible pages");
  return [...urls.values()];
}

export async function collectWebsite(
  raw: string,
  sitemap: boolean,
  fetcher: FetchPage = fetchPage,
) {
  const start = canonicalSite(raw);
  const lifetime = AbortSignal.timeout(limits.crawlMs);
  const read = async (first: URL, allowed?: (url: URL) => boolean) => {
    let url = first;
    for (let step = 0; step <= limits.redirects; step++) {
      lifetime.throwIfAborted();
      if (allowed && !allowed(url))
        throw invalid("Page is excluded by robots.txt");
      const response = await fetcher(url, lifetime);
      if (![301, 302, 303, 307, 308].includes(response.status))
        return { ...response, url };
      if (!response.location) throw invalid("Invalid website redirect");
      url = canonicalSite(new URL(response.location, url).href);
      if (url.origin !== start.origin)
        throw invalid("Website redirect must stay on its original origin");
    }
    throw invalid("Website redirects exceeded the limit");
  };
  try {
    const robots = await read(new URL("/robots.txt", start));
    if (robots.status !== 200 && robots.status !== 404 && robots.status !== 410)
      throw robots.status >= 500 || robots.status === 429
        ? transient()
        : invalid("Website access could not be verified");
    const allowed = robotsRules(robots.body);
    let pages = [start];
    if (sitemap) {
      const feed = await read(start, allowed);
      if (
        feed.status !== 200 ||
        !["application/xml", "text/xml"].includes(feed.mime)
      )
        throw invalid("Expected an accessible XML sitemap");
      pages = sitemapUrls(feed.body, start.origin);
    }
    const sections: Section[] = [];
    let bytes = 0;
    for (const page of pages) {
      const result = await read(page, allowed);
      if (result.status >= 500 || result.status === 429) throw transient();
      if (
        result.status !== 200 ||
        !["text/html", "application/xhtml+xml"].includes(result.mime)
      )
        throw invalid("Expected an accessible HTML page");
      for (const row of htmlSections(result.body, result.url)) {
        bytes += Buffer.byteLength(row.content);
        if (bytes > limits.extractedBytes) throw new AppError("TOO_LARGE");
        sections.push({ ...row, record: sections.length });
      }
    }
    if (!sections.length) throw invalid("Website has no extractable text");
    return sections;
  } catch (error) {
    if (lifetime.aborted) throw transient();
    throw error;
  }
}
