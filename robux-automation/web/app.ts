// /app, the signed-in workspace: the light theme and the dot ground. The
// workspace's behaviour stays in public/js/storefront/app.js; this only
// dresses it to match the landing page.
import './app/app.css';
import { mount } from 'svelte';
import DotGrid from './lib/svelte-bits/DotGrid.svelte';

const dots = document.getElementById('dots');
if (dots) {
  mount(DotGrid, {
    target: dots,
    props: { dotSize: 3, gap: 26, baseColor: '#c9d8fb', activeColor: '#2f6bff', proximity: 120, shockRadius: 220, shockStrength: 3, glow: 0.2 }
  });
}
