import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { defineConfig } from "vitepress";

const site = "https://zeropaz.com/";
const docs = "https://docs.zeropaz.com";

// Only forward paths that were published on the original combined site.
const guides = [
  "getting-started", "demo", "agent-quickstart", "provider-quickstart", "coding-agents",
  "protocol", "wallet-testing", "emulator-testing", "vision", "roadmap",
];

export default defineConfig({
  title: "Zeropaz",
  appearance: false,
  head: [
    ["link", { rel: "icon", href: "/brand/mark.svg", type: "image/svg+xml" }],
    ["link", { rel: "describedby", href: `${docs}/llms.txt` }],
    ["meta", { property: "og:type", content: "website" }],
    ["meta", { property: "og:site_name", content: "Zeropaz" }],
    ["meta", { property: "og:image", content: `${site}social-preview.png` }],
    ["meta", { property: "og:image:alt", content: "Zeropaz: Identity separation for agentic bookings. A digital wallet holds an ID and a boarding pass." }],
    ["meta", { name: "twitter:card", content: "summary_large_image" }],
  ],
  transformHead: ({ pageData }) => pageData.relativePath === "index.md" ? [
    ["link", { rel: "canonical", href: site }],
    ["meta", { property: "og:url", content: site }],
    ["meta", { property: "og:title", content: `${pageData.title} | ${pageData.frontmatter.titleTemplate}` }],
    ["meta", { property: "og:description", content: pageData.description }],
  ] : [],
  buildEnd({ outDir }) {
    const redirects = guides.flatMap(page => [
      `/${page} ${docs}/${page} 301`,
      ...(page === "demo" ? [] : [`/${page}/ ${docs}/${page} 301`]),
      `/${page}.html ${docs}/${page} 301`,
      `/${page}.md ${docs}/${page}.md 301`,
    ]);
    // /demo is the guide, but /demo/ is the standalone interactive replay.
    redirects.push(
      `/index.md ${docs}/index.md 301`,
      `/llms.txt ${docs}/llms.txt 301`,
      `/llms-full.txt ${docs}/llms-full.txt 301`,
      `/demo/* ${docs}/demo/:splat 301`,
      `/emulator/* ${docs}/emulator/:splat 301`,
    );
    writeFileSync(join(outDir, "_redirects"), `${redirects.join("\n")}\n`);
  },
});
