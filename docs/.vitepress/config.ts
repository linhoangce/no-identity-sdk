import { defineConfig, type DefaultTheme } from "vitepress";
import { writeLlms } from "./llms.ts";

const repo = "https://github.com/zeropaz/no-identity-sdk";
const site = "https://docs.zeropaz.com/";
const home = "https://zeropaz.com/";
const base = "/";
const description = "TypeScript SDKs for booking providers and AI agents. Verify passenger ID directly from a digital wallet and return a booking reference to the agent.";

const sidebar: DefaultTheme.SidebarItem[] = [
  { text: "Introduction", items: [{ text: "Getting started", link: "/getting-started" }, { text: "The web demo", link: "/demo" }] },
  {
    text: "Guides",
    items: [
      { text: "Personal agent quickstart", link: "/agent-quickstart" },
      { text: "Booking provider quickstart", link: "/provider-quickstart" },
      { text: "Building with coding agents", link: "/coding-agents" },
    ],
  },
  {
    text: "Reference",
    items: [
      { text: "Protocol and wallet profiles", link: "/protocol" },
      { text: "JSON Schemas", link: `${repo}/tree/main/docs/schemas` },
    ],
  },
  {
    text: "Testing",
    items: [
      { text: "Testing with a real wallet", link: "/wallet-testing" },
      { text: "Testing on an Android emulator", link: "/emulator-testing" },
    ],
  },
  {
    text: "Project",
    items: [
      { text: "Our vision", link: "/vision" },
      { text: "Roadmap", link: "/roadmap" },
      { text: "Contributing", link: `${repo}/blob/main/CONTRIBUTING.md` },
      { text: "Security", link: `${repo}/blob/main/SECURITY.md` },
      { text: "Changelog", link: `${repo}/blob/main/CHANGELOG.md` },
    ],
  },
];

export default defineConfig({
  title: "No Identity SDK",
  description,
  lang: "en-US",
  base,
  srcExclude: ["landing/**"],
  head: [
    ["link", { rel: "icon", href: `${home}brand/mark.svg`, type: "image/svg+xml" }],
    ["meta", { name: "theme-color", content: "#0b2545" }],
    ["meta", { property: "og:type", content: "website" }],
    ["meta", { property: "og:site_name", content: "No Identity SDK" }],
    ["meta", { property: "og:image", content: `${home}social-preview.png` }],
    ["meta", { property: "og:image:alt", content: "Zeropaz: Identity separation for agentic bookings. A digital wallet holds an ID and a boarding pass." }],
    ["meta", { name: "twitter:card", content: "summary_large_image" }],
  ],
  markdown: {
    // Mermaid blocks, such as the flow diagram included from the README, are drawn in the browser by MermaidDiagram.
    config(md) {
      const fence = md.renderer.rules.fence!;
      md.renderer.rules.fence = (tokens, index, options, env, self) => {
        const token = tokens[index]!;
        return token.info.trim() === "mermaid" ? `<MermaidDiagram code="${encodeURIComponent(token.content)}" />` : fence(tokens, index, options, env, self);
      };
    },
  },
  // Every page points agents at its Markdown copy and at llms.txt (https://llmstxt.org).
  transformHead: ({ pageData }) => {
    const url = pageData.relativePath === "index.md" ? site : site + pageData.relativePath.replace(/\.md$/, "");
    return [
      ["link", { rel: "canonical", href: url }],
      ["meta", { property: "og:title", content: pageData.title || "No Identity SDK" }],
      ["meta", { property: "og:description", content: pageData.description || description }],
      ["meta", { property: "og:url", content: url }],
      ["link", { rel: "alternate", type: "text/markdown", href: `${base}${pageData.relativePath}` }],
      ["link", { rel: "describedby", href: `${base}llms.txt` }],
    ];
  },
  buildEnd: config => writeLlms(config, {
    site, sidebar, title: "No Identity SDK", summary: description,
    descriptions: {
      "/getting-started": "Run the web demo in four commands, try the three-terminal demo, check a change and run the packed consumer.",
      "/demo": "What the web demo shows, what is real and what is simulated, and why the traveler opens the provider's page before the wallet.",
      "/agent-quickstart": "Build a personal agent with `AgentClient`: pin the provider's keys, show and approve the offer, authorize, send the wallet link and follow the booking to completion.",
      "/provider-quickstart": "Build a booking provider with `createBookingService`: offers, configuration, the share page, the reservation sink and what real data requires.",
      "/coding-agents": "The Markdown forms of these docs, and rules to paste into the AGENTS.md of a project that uses the SDK.",
      "/protocol": "The no-identity/0.2 routes, request proofs, transaction states and the supported wallet profiles.",
      [`${repo}/tree/main/docs/schemas`]: "JSON Schemas for the signed documents and the wire messages.",
      "/wallet-testing": "How to run the demo provider against a real wallet (the Multipaz Test App, Apple Wallet or Google Wallet), how to read a rejected wallet response, and what to report.",
      "/emulator-testing": "Verified reproduction of the full wallet flow on an Android emulator: AVD setup, Google account and lockscreen requirements, Chrome 141+, the Multipaz Test App, adb reverse and troubleshooting.",
      "/vision": "One provider integration across supported AI agents and digital wallets: the goal, how it could work and what has been tested.",
      "/roadmap": "Known gaps: real-wallet verification, a durable store, agent linking, agent state persistence, revocation checking and an MCP tool wrapper.",
      [`${repo}/blob/main/CONTRIBUTING.md`]: "Ground rules, setup, commands and pull request requirements.",
      [`${repo}/blob/main/SECURITY.md`]: "How to report a vulnerability, and the security model.",
      [`${repo}/blob/main/CHANGELOG.md`]: "Changes by release.",
    },
    notes: [
      "- Early preview: the Multipaz Test App completed an Annex C presentation on an Android emulator. Apple Wallet and Google Wallet remain unverified. Use synthetic identities only, never real identities or real bookings.",
      "- The packages are on npm: `npm install @no-identity/agent` for a personal agent, `npm install @no-identity/booking-provider` for a booking provider.",
      "- The personal agent never receives identity values: the traveler's wallet sends them to the booking provider. Code on the agent side must not ask for, store, log or forward a name, birth date or document number.",
      "- Agents use `@no-identity/agent` (`AgentClient`); booking providers use `@no-identity/booking-provider` (`createBookingService`).",
      "- Rules to give a coding agent working in a project that uses the SDK: [Building with coding agents](coding-agents.md).",
    ].join("\n"),
  }),
  themeConfig: {
    nav: [
      { text: "Zeropaz", link: home },
      { text: "Getting started", link: "/getting-started" },
      { text: "Vision", link: "/vision" },
      { text: "Demo", link: "/demo" },
    ],
    sidebar,
    socialLinks: [{ icon: "github", link: repo }],
    search: { provider: "local" },
    editLink: {
      pattern: ({ filePath }) => `https://github.com/zeropaz/no-identity-sdk/edit/main/${filePath === "vision.md" ? "VISION.md" : `docs/${filePath}`}`,
      text: "Edit this page on GitHub",
    },
    footer: { message: "Released under the Apache-2.0 license." },
  },
});
