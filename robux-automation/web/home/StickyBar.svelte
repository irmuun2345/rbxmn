<!-- Phone only: while the checkout card is off screen, the chosen amount and
     a way back to it stay one tap away. -->
<script lang="ts">
	import { onMount } from 'svelte';
	import { checkout } from './checkout/store.svelte';
	import { formatMnt, formatNumber } from '../../public/js/common/format.js';

	let offscreen = $state(false);

	onMount(() => {
		const card = document.getElementById('checkout');
		if (!card) return;
		const observer = new IntersectionObserver(([entry]) => (offscreen = !entry.isIntersecting), { threshold: 0.05 });
		observer.observe(card);
		return () => observer.disconnect();
	});

	const back = () => document.getElementById('checkout')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
</script>

{#if offscreen && checkout.selected && !checkout.order}
	<div class="lp-sticky" role="region" aria-label="Сонгосон хэмжээ">
		<span>
			<strong>{formatNumber(checkout.selected.robuxAmount)} Robux</strong>
			<small>{formatMnt(checkout.priceFor(checkout.selected))}</small>
		</span>
		<button type="button" class="lp-cta is-compact" onclick={back}>Үргэлжлүүлэх</button>
	</div>
{/if}
