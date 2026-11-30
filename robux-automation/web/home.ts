// Homepage islands. index.html keeps static markup for each slot so the page
// reads the same before this runs or if it fails; each island replaces the
// static piece it sits on once it mounts.
import './home/theme.css';
import './home/page.css';
import { mount } from 'svelte';
import { initShell } from '../public/js/storefront/shell.js';
import { RETURN_PATH } from './home/checkout/store.svelte';
import DotGrid from './lib/svelte-bits/DotGrid.svelte';
import Art from './home/Art.svelte';
import Ribbon from './home/Ribbon.svelte';
import Checkout from './home/Checkout.svelte';
import StickyBar from './home/StickyBar.svelte';

function island(id: string, mountInto: (target: HTMLElement) => void) {
  const target = document.getElementById(id);
  if (!target) return;
  target.replaceChildren();
  mountInto(target);
  target.classList.add('is-live');
}

// Signing in from the sheet comes back to this page's checkout.
initShell({ next: RETURN_PATH });

island('dots', (target) =>
  mount(DotGrid, {
    target,
    props: {
      dotSize: 3,
      gap: 26,
      baseColor: '#c9d8fb',
      activeColor: '#2f6bff',
      proximity: 120,
      shockRadius: 220,
      shockStrength: 3,
      glow: 0.2
    }
  })
);
island('art', (target) => mount(Art, { target }));
island('ribbon', (target) => mount(Ribbon, { target }));
island('checkout', (target) => mount(Checkout, { target }));
island('sticky', (target) => mount(StickyBar, { target }));
