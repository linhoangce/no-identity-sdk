<script setup lang="ts">
import { ref } from "vue";

defineProps<{ email: string }>();

const menuOpen = ref(false);
const player = ref<HTMLDialogElement>();
const video = ref<HTMLVideoElement>();

function onHeaderBlur(event: FocusEvent) {
  if (event.currentTarget instanceof HTMLElement && event.relatedTarget instanceof Node &&
      !event.currentTarget.contains(event.relatedTarget)) menuOpen.value = false;
}

function playDemo() {
  player.value?.showModal();
  // If playback is blocked, the native controls remain available.
  video.value?.play().catch(() => video.value?.focus());
}
</script>

<template>
  <div class="zeropaz" id="top">
    <div class="container">
      <header @keydown.esc="menuOpen = false" @focusout="onHeaderBlur">
        <a href="#top" class="brand"><img src="/brand/mark.svg" width="36" height="32" alt="">Zeropaz</a>
        <button class="menu" type="button" aria-controls="site-nav" :aria-expanded="menuOpen" @click="menuOpen = !menuOpen">
          {{ menuOpen ? 'Close' : 'Menu' }}
        </button>
        <nav id="site-nav" aria-label="Main" :class="{ open: menuOpen }" @click="menuOpen = false">
          <a href="#demo">Demo</a>
          <a href="#how-it-works-at-checkout">How it works</a>
          <a href="#for-airlines-and-booking-platforms">For providers</a>
          <a href="#no-identity-sdk">Developers</a>
        </nav>
        <a class="github" href="https://github.com/zeropaz/no-identity-sdk">
          <svg aria-hidden="true" width="21" height="21" viewBox="0 0 24 24" fill="currentColor">
            <path d="M12 .297c-6.63 0-12 5.373-12 12 0 5.303 3.438 9.8 8.205 11.385.6.113.82-.258.82-.577l-.015-2.04c-3.338.724-4.042-1.61-4.042-1.61-.546-1.387-1.335-1.756-1.335-1.756-1.087-.744.084-.729.084-.729 1.205.084 1.838 1.236 1.838 1.236 1.07 1.835 2.809 1.304 3.495.997.108-.775.418-1.305.762-1.605-2.665-.3-5.466-1.332-5.466-5.93 0-1.31.465-2.38 1.235-3.22-.135-.303-.54-1.523.105-3.176 0 0 1.005-.322 3.3 1.23.96-.267 1.98-.399 3-.405 1.02.006 2.04.138 3 .405 2.28-1.552 3.285-1.23 3.285-1.23.645 1.653.24 2.873.12 3.176.765.84 1.23 1.91 1.23 3.22 0 4.61-2.805 5.625-5.475 5.92.42.36.81 1.095.81 2.22l-.015 3.285c0 .315.21.69.825.57C20.565 22.092 24 17.592 24 12.297c0-6.627-5.373-12-12-12Z"/>
          </svg>GitHub
        </a>
      </header>
      <main>
        <div class="hero">
          <div><slot name="hero" /></div>
          <img class="wallet" src="/brand/wallet.webp" width="1550" height="1375" alt="A wallet holding a digital ID and a boarding pass from Los Angeles to San Francisco" fetchpriority="high">
        </div>
        <a href="/booking-demo.mp4" id="demo" class="film" aria-haspopup="dialog" @click.prevent="playDemo">
          <span class="play" aria-hidden="true">
            <svg width="24" height="24" viewBox="0 0 24 24" fill="currentColor">
              <path d="M6 4.7Q6 2.8 7.8 3.8L21 11Q22.7 12 21 13L7.8 20.2Q6 21.2 6 19.3Z" />
            </svg>
          </span>
          Watch the demo <span class="duration" aria-label="30 seconds">0:30</span>
        </a>
        <dialog ref="player" aria-label="Flight booking demo" @click.self="player?.close()" @close="video?.pause()">
          <div class="player-bar">
            <a href="https://docs.zeropaz.com/demo" @click="player?.close()">Inspect the requests</a>
            <button type="button" autofocus @click="player?.close()">Close</button>
          </div>
          <video ref="video" controls playsinline preload="none" src="/booking-demo.mp4" aria-label="A simulated wallet shares synthetic ID details with Pacific Air while the AI agent only receives a booking confirmation."></video>
        </dialog>
        <slot />
      </main>
      <footer>
        <a class="brand" href="#top"><img src="/brand/mark.svg" width="26" height="24" alt="">Zeropaz</a>
        <a class="contact" :href="`mailto:${email}`">{{ email }}</a>
        <div class="resources">
          <a href="https://docs.zeropaz.com/vision">Vision</a>
          <a href="https://docs.zeropaz.com/roadmap">Roadmap</a>
          <a href="https://github.com/zeropaz/no-identity-sdk/security">Security</a>
        </div>
      </footer>
    </div>
  </div>
</template>

<style>
@font-face {
  font-family: "DM Sans";
  src: url("/brand/dm-sans.woff2") format("woff2");
  font-weight: 100 1000;
  font-display: swap;
}

.zeropaz {
  --ink: #101626;
  --copy: #444e61;
  --blue: #2056e5;
  --paper: #fbfbf9;
  --rule: #d8dce3;
  color-scheme: light;
  color: var(--ink);
  background: var(--paper);
  font: 450 18px/1.55 "DM Sans", sans-serif;
  letter-spacing: -.018em;
}
.zeropaz .container { width: min(84%, 1192px); margin-inline: auto; }
.zeropaz :where(header, nav, footer, .brand, .github, .actions p, .film, .player-bar) {
  display: flex;
  align-items: center;
}
.zeropaz :is(header, footer) {
  justify-content: space-between;
  height: 96px;
  font-size: 16px;
  font-weight: 550;
}
.zeropaz header { position: relative; }
.zeropaz .brand { gap: 9px; font-weight: 730; font-size: 29px; letter-spacing: -.06em; }
.zeropaz nav { gap: clamp(24px, 3.2vw, 50px); }
.zeropaz .menu, .zeropaz .header-anchor { display: none; }
.zeropaz .github { gap: 9px; }
.zeropaz :is(nav, footer) a:hover, .zeropaz .github:hover { color: var(--blue); }
.zeropaz .hero {
  display: grid;
  grid-template-columns: 55% 45%;
  align-items: center;
  padding-block: clamp(28px, 2.6vw, 42px) clamp(28px, 2.8vw, 46px);
}
.zeropaz .wallet {
  width: 105%;
  max-width: none;
  animation: settle .65s ease-out;
}
@keyframes settle {
  from { transform: translateY(-12px) rotate(2deg); }
}
.zeropaz h1 {
  font-size: min(5.25vw, 74px);
  font-weight: 570;
  letter-spacing: -.06em;
  line-height: 1.07;
  text-wrap: balance;
}
.zeropaz .hero h1 + p {
  font-size: clamp(17px, 1.47vw, 21px);
  line-height: 1.5;
  margin: 28px 0 34px;
  text-wrap: balance;
  color: var(--copy);
}
.zeropaz .actions p { gap: 14px; flex-wrap: wrap; }
.zeropaz :is(.actions, .partner) :where(p) a {
  display: inline-flex;
  justify-content: center;
  align-items: center;
  gap: 14px;
  padding: 0 24px;
  min-height: 54px;
  border-radius: 100px;
  font-size: 16px;
  font-weight: 600;
}
.zeropaz .actions a:first-child { color: white; background: var(--blue); }
.zeropaz .actions a:first-child:hover { background: #1042c2; }
.zeropaz .actions a + a { border: 1px solid #aab1bb; }
.zeropaz .actions a + a:hover { border-color: var(--ink); }
.zeropaz .actions a:first-child::after, .zeropaz section:not(.partner) :where(p, li) a::after {
  content: "";
  width: 1.2em;
  height: 1.2em;
  display: inline-block;
  background: currentColor;
  mask: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 20 20'%3E%3Cpath d='M2 10h16M11 3l7 7-7 7' fill='none' stroke='black' stroke-width='1.7'/%3E%3C/svg%3E") center / contain no-repeat;
}
.zeropaz .film {
  /* Cropped and recolored from https://images.unsplash.com/photo-1436491865332-7a61a109cc05 */
  background: #243b60 url("/brand/flight.webp") center 51% / cover;
  min-height: clamp(200px, 19vw, 275px);
  border-radius: 24px;
  padding: 0 6%;
  gap: 20px;
  color: white;
  font-size: clamp(22px, 1.95vw, 30px);
  font-weight: 550;
  letter-spacing: -.04em;
}
.zeropaz .play {
  display: grid;
  place-items: center;
  width: 68px;
  aspect-ratio: 1;
  border-radius: 50%;
  background: white;
  color: var(--ink);
}
.zeropaz .film:hover .play { background: var(--blue); color: white; }
.zeropaz .duration { font-size: .62em; letter-spacing: 0; font-weight: 650; }
.zeropaz dialog {
  margin: auto;
  background: #0d1626;
  color: white;
  width: min(92vw, 144vh, 1440px);
  padding: 0;
  border: 0;
  border-radius: 16px;
}
.zeropaz dialog::backdrop { background: rgb(4 9 19 / .82); }
.zeropaz .player-bar { justify-content: space-between; padding: 10px 20px; font-size: 16px; }
.zeropaz .player-bar button { padding: 6px; }
.zeropaz .player-bar :is(button, a):hover { text-decoration: underline; }
.zeropaz video { width: 100%; aspect-ratio: 16/9; }
.zeropaz section { padding-block: clamp(52px, 6vw, 86px); color: var(--copy); }
.zeropaz h2 {
  font-weight: 530;
  font-size: clamp(34px, 3.5vw, 50px);
  line-height: 1.09;
  letter-spacing: -.055em;
  color: var(--ink);
  text-wrap: balance;
  scroll-margin-top: 36px;
}
.zeropaz .steps ol {
  display: grid;
  grid-template-columns: repeat(3, 1fr);
  gap: 5%;
  margin-block: 48px 24px;
  counter-reset: step;
}
.zeropaz .steps li { counter-increment: step; }
.zeropaz .steps strong {
  display: block;
  font-size: 22px;
  font-weight: 580;
  letter-spacing: -.035em;
  margin-bottom: 8px;
  color: var(--ink);
}
.zeropaz .steps strong::before { content: counter(step) ". "; color: var(--blue); }
.zeropaz section :where(p, li) a {
  display: inline-flex;
  align-items: center;
  gap: 10px;
  color: var(--blue);
  font-weight: 550;
  padding-block: 6px;
}
.zeropaz section a:hover { text-decoration: underline; text-underline-offset: .22em; }
.zeropaz .split {
  display: grid;
  grid-template-columns: 46% 46%;
  justify-content: space-between;
  border-top: 1px solid var(--rule);
}
.zeropaz .split p:first-child { margin-bottom: 18px; }
.zeropaz .split li a { width: 100%; justify-content: space-between; }
.zeropaz .partner {
  background: #e9efff;
  border-radius: 24px;
  padding-inline: 6%;
  text-align: center;
  text-wrap: balance;
}
.zeropaz .partner h2 { margin-bottom: 18px; }
.zeropaz .partner p a { background: var(--blue); color: white; margin-top: 26px; }
.zeropaz footer { gap: 28px; font-size: 15px; }
.zeropaz footer .brand { font-size: 21px; }
.zeropaz footer .contact { margin-right: auto; }
.zeropaz footer .resources { display: flex; gap: inherit; }

@media (min-width: 1081px) and (max-height: 820px) {
  .zeropaz header { height: 80px; }
  .zeropaz .hero { padding-block: 16px 22px; }
  .zeropaz .wallet { width: 98%; margin-inline: auto; }
  .zeropaz .film { min-height: 220px; }
}
@media (max-width: 1080px) {
  .zeropaz .container { width: 90%; }
  .zeropaz :is(header, footer) { height: 80px; }
  .zeropaz .actions a { padding: 0 18px; min-height: 48px; font-size: 15px; }
  .zeropaz .steps ol { gap: 3%; }
  .zeropaz .steps strong { font-size: 19px; }
  .zeropaz .film { background-color: rgb(6 22 46 / .5); background-blend-mode: multiply; }
}
@media (max-width: 820px) {
  .zeropaz { font-size: 17px; }
  .zeropaz .brand { font-size: 24px; gap: 7px; }
  .zeropaz .brand img { width: 29px; }
  .zeropaz header { height: 72px; gap: 24px; }
  .zeropaz .github { margin-left: auto; }
  .zeropaz .menu { display: block; order: 1; padding-block: 10px; font: inherit; }
  .zeropaz nav { display: none; }
  .zeropaz nav.open {
    display: grid;
    position: absolute;
    inset: 100% -5.55% auto;
    padding: 8px 5% 18px;
    background: var(--paper);
    z-index: 1;
    gap: 0;
    border-bottom: 1px solid var(--rule);
  }
  .zeropaz nav a { padding: 12px 0; }
  .zeropaz .hero { grid-template-columns: 1fr; justify-items: center; text-align: center; gap: 26px; padding: 34px 0 16px; }
  .zeropaz h1 { font-size: min(10vw, 68px); }
  .zeropaz .hero h1 + p { margin: 22px 0 26px; }
  .zeropaz .actions p { justify-content: center; gap: 10px; }
  .zeropaz .wallet { width: min(96%, 420px); }
  .zeropaz .steps ol, .zeropaz .split { grid-template-columns: 100%; gap: 26px; }
  .zeropaz .steps ol { margin-block: 28px 16px; }
  .zeropaz .film { gap: 12px; font-size: 22px; min-height: 175px; background-position-x: left; }
  .zeropaz .play { width: 50px; }
  .zeropaz .film, .zeropaz .partner { border-radius: 16px; }
  .zeropaz footer { gap: 16px; font-size: 14px; }
  .zeropaz footer .brand { font-size: 19px; }
}
@media (max-width: 620px) {
  .zeropaz footer { height: auto; flex-wrap: wrap; padding-block: 24px; }
  .zeropaz footer .contact { margin: 0 0 0 auto; }
  .zeropaz footer .resources { width: 100%; justify-content: space-between; }
}
@media (max-width: 480px) {
  .zeropaz .film { font-size: 18px; gap: 10px; }
  .zeropaz .play { width: 42px; flex-shrink: 0; }
  .zeropaz .actions a { font-size: 14px; min-height: 46px; padding: 0 12px; }
  .zeropaz .actions a:first-child::after { display: none; }
  .zeropaz .partner p a { font-size: 14px; padding: 0 14px; }
}
@media (max-width: 374px) {
  .zeropaz .actions p { flex-direction: column; }
  .zeropaz .actions a { width: 100%; }
  .zeropaz .film { font-size: 16px; gap: 8px; }
}
</style>
