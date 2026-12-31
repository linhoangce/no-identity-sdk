// Agent-readable copies of the site, following https://llmstxt.org: llms.txt (an index of the
// pages), llms-full.txt (every page in one file) and a Markdown copy of every page at the same
// path as its HTML page. Written after each build from the Markdown sources.

import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import type { DefaultTheme, SiteConfig } from "vitepress";

export interface LlmsOptions {
  /** The published site, with a trailing slash. Relative links in llms.txt resolve against it. */
  site: string;
  title: string;
  summary: string;
  /** Guidance for agents, shown under the summary. */
  notes: string;
  sidebar: DefaultTheme.SidebarItem[];
  /** One line per sidebar link for llms.txt. Pages without one get their first paragraph. */
  descriptions: Record<string, string>;
}

// <!--@include: ../README.md#flow--> and similar, as VitePress expands them.
function expandIncludes(text: string, file: string): string {
  return text.replace(/<!--\s*@include:\s*([^#\s]+?)(?:#([\w-]+))?\s*-->/g, (_, path: string, region?: string) => {
    const included = readFileSync(resolve(dirname(file), path), "utf8");
    if (!region) return included;
    const lines = included.split(/\r?\n/);
    const start = lines.findIndex(line => line.trim() === `<!-- #region ${region} -->`);
    const end = lines.findIndex(line => line.trim() === `<!-- #endregion ${region} -->`);
    return start >= 0 && end > start ? lines.slice(start + 1, end).join("\n") : "";
  });
}

/** A site path such as /protocol#profiles or /#demo as the URL of its Markdown copy. */
function markdownUrl(path: string, site: string): string {
  const [page = "", hash] = path.split("#");
  let name = page.replace(/^\//, "");
  if (!name || name.endsWith("/")) name += "index.md";
  else if (name.endsWith(".html")) name = `${name.slice(0, -".html".length)}.md`;
  else if (!/\.\w+$/.test(name)) name += ".md";
  return `${site}${name}${hash ? `#${hash}` : ""}`;
}

function clean(markdown: string, site: string): string {
  const out: string[] = [];
  let container = false;
  for (const line of markdown.split(/\r?\n/)) {
    const opened = /^:::\s*\w+\s*(.*)$/.exec(line);
    if (!container && opened) {
      container = true;
      if (opened[1]) out.push(`> **${opened[1]}**`, ">");
      continue;
    }
    if (container && line.trim() === ":::") {
      container = false;
      continue;
    }
    // Omit component markup, embedded media and comments.
    if (/^\s*</.test(line)) continue;
    out.push(container ? `> ${line}`.trimEnd() : line);
  }
  return out.join("\n")
    .replace(/\]\((\/[^)\s]*)\)/g, (_, path: string) => `](${markdownUrl(path, site)})`)
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/** The first paragraph after the title, cut at a sentence end, for the page's line in llms.txt. */
function summary(markdown: string): string {
  const paragraph = markdown.split(/\n\s*\n/).map(block => block.trim()).find(block => block && !/^(#|>|-|\||```|\d+\.)/.test(block)) ?? "";
  const text = paragraph.replace(/\s+/g, " ").replace(/\[([^\]]+)\]\([^)]+\)/g, "$1");
  if (text.length <= 220) return text;
  const cut = text.slice(0, 220).lastIndexOf(". ");
  return cut > 60 ? text.slice(0, cut + 1) : `${text.slice(0, 217)}…`;
}

// GitHub file links point at the raw file, which agents can read without the GitHub page around it.
const raw = (url: string) => url.replace(/^https:\/\/github\.com\/([^/]+\/[^/]+)\/blob\//, "https://raw.githubusercontent.com/$1/");

export function writeLlms(config: SiteConfig, options: LlmsOptions): void {
  const { site } = options;
  const copies = new Map<string, string>();
  for (const page of config.pages) {
    const file = join(config.srcDir, page);
    const source = expandIncludes(readFileSync(file, "utf8").replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n/, ""), file);
    const markdown = clean(source, site);
    copies.set(page, `${markdown}\n`);
    writeFileSync(join(config.outDir, page), `${markdown}\n`);
  }

  const index = [`# ${options.title}`, "", `> ${options.summary}`, "", `Base URL: ${site}`, "", options.notes.trim(), ""];
  const order = ["index.md"];
  const tagline = summary(copies.get("index.md") ?? "") || options.summary;
  index.push("## Overview", "", `- [${options.title}](index.md): ${tagline}`, "");
  for (const group of options.sidebar) {
    index.push(`## ${group.text}`, "");
    for (const item of group.items ?? []) {
      if (!item.link || !item.text) continue;
      if (/^https?:/.test(item.link)) {
        const note = options.descriptions[item.link];
        index.push(`- [${item.text}](${raw(item.link)})${note ? `: ${note}` : ""}`);
        continue;
      }
      const page = `${item.link.replace(/^\//, "").split("#")[0]}.md`;
      if (!copies.has(page)) throw new Error(`llms.txt: the sidebar links to ${item.link}, which is not a page`);
      if (!order.includes(page)) order.push(page);
      index.push(`- [${item.text}](${page}): ${options.descriptions[item.link] ?? summary(copies.get(page)!.replace(/^# .*\n/, ""))}`);
    }
    index.push("");
  }
  index.push("## Optional", "", "- [llms-full.txt](llms-full.txt): every page above in one file", "");
  writeFileSync(join(config.outDir, "llms.txt"), index.join("\n"));

  const full = order.map(page => `<!-- Source: ${site}${page} -->\n\n${copies.get(page)!.trim()}`);
  writeFileSync(join(config.outDir, "llms-full.txt"), `${full.join("\n\n---\n\n")}\n`);
}
