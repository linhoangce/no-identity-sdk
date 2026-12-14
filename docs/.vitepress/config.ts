import { defineConfig } from "vitepress";

const repo = "https://github.com/linhoangce/no-identity-sdk";

export default defineConfig({
  title: "No Identity SDK",
  description: "TypeScript SDKs that let a personal AI agent book for a traveler without ever receiving the traveler's identity.",
  lang: "en-US",
  base: "/no-identity-sdk/",
  head: [["meta", { name: "theme-color", content: "#0b2545" }]],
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
  themeConfig: {
    nav: [
      { text: "Documentation", link: "/getting-started", activeMatch: "^/(?!demo|index)[a-z]" },
      { text: "Demo", link: "/demo" },
    ],
    sidebar: [
      { text: "Introduction", items: [{ text: "Getting started", link: "/getting-started" }, { text: "The web demo", link: "/demo" }] },
      { text: "Guides", items: [{ text: "Personal agent quickstart", link: "/agent-quickstart" }, { text: "Booking provider quickstart", link: "/provider-quickstart" }] },
      {
        text: "Reference",
        items: [
          { text: "Protocol and wallet profiles", link: "/protocol" },
          { text: "JSON Schemas", link: `${repo}/tree/main/docs/schemas` },
        ],
      },
      { text: "Testing", items: [{ text: "Testing with a real wallet", link: "/wallet-testing" }] },
      {
        text: "Project",
        items: [
          { text: "Roadmap", link: "/roadmap" },
          { text: "Contributing", link: `${repo}/blob/main/CONTRIBUTING.md` },
          { text: "Security", link: `${repo}/blob/main/SECURITY.md` },
          { text: "Changelog", link: `${repo}/blob/main/CHANGELOG.md` },
        ],
      },
    ],
    socialLinks: [{ icon: "github", link: repo }],
    search: { provider: "local" },
    editLink: { pattern: `${repo}/edit/main/docs/:path`, text: "Edit this page on GitHub" },
    footer: { message: "Released under the Apache-2.0 license." },
  },
});
