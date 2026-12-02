<!-- Live bonus event: what it gives and how long is left. Hidden when none. -->
<script lang="ts">
	import { checkout } from './checkout/store.svelte';
	import { ART } from './art';

	let now = $state(Date.now());

	$effect(() => {
		const timer = setInterval(() => (now = Date.now()), 30_000);
		return () => clearInterval(timer);
	});

	const left = $derived.by(() => {
		const end = checkout.event ? new Date(checkout.event.endsAt).getTime() : 0;
		const ms = end - now;
		if (!end || ms <= 0) return '';
		const days = Math.floor(ms / 86_400_000);
		const hours = Math.floor((ms % 86_400_000) / 3_600_000);
		return days > 0 ? `${days} өдөр ${hours} цаг` : `${hours} цаг`;
	});
</script>

{#if checkout.event}
	<a class="lp-ribbon" href="#checkout">
		<span class="lp-ribbon-art" aria-hidden="true"><img src={ART.bonus} alt="" /></span>
		<span class="lp-ribbon-tag">+{checkout.event.bonusPercent}%</span>
		<span>Бонус Robux бүх багцад</span>
		{#if left}<span class="lp-ribbon-time">{left} үлдлээ</span>{/if}
	</a>
{/if}
