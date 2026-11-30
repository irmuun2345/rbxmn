// Sub-pages (gift cards, promos, invite, FAQ, products, delivery, refund):
// the light theme and the dot ground. Each page keeps its own script for its
// behaviour (sign-in sheet, live figures); this only dresses it.
import './site/site.css';
import { mount } from 'svelte';
import DotGrid from './lib/svelte-bits/DotGrid.svelte';

const dots = document.getElementById('dots');
if (dots) {
  mount(DotGrid, {
    target: dots,
    props: { dotSize: 3, gap: 26, baseColor: '#c9d8fb', activeColor: '#2f6bff', proximity: 120, shockRadius: 220, shockStrength: 3, glow: 0.2 }
  });
}
