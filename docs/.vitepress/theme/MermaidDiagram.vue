<script setup lang="ts">
// Draws a Mermaid block in the browser, in the site's light or dark theme. Mermaid loads only on
// pages that have a diagram.
import { onMounted, ref, watch } from "vue";
import { useData } from "vitepress";

const props = defineProps<{ code: string }>();
const { isDark } = useData();
const host = ref<HTMLElement>();
let drawn = 0;

async function draw() {
  const { default: mermaid } = await import("mermaid");
  mermaid.initialize({ startOnLoad: false, securityLevel: "strict", theme: isDark.value ? "dark" : "default" });
  const { svg } = await mermaid.render(`mermaid-diagram-${++drawn}-${Math.random().toString(36).slice(2, 8)}`, decodeURIComponent(props.code));
  if (host.value) host.value.innerHTML = svg;
}

onMounted(draw);
watch(isDark, draw);
</script>

<template>
  <div ref="host" class="mermaid-diagram" role="img" aria-label="Sequence diagram"></div>
</template>
