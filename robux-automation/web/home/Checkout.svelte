<!-- The whole top-up on one card: how much → how (methods appear once an
     amount is picked, already checked against the account) → pay → track. -->
<script lang="ts">
	import { onMount, tick } from 'svelte';
	import { slide } from 'svelte/transition';
	import ClickSpark from '../lib/svelte-bits/ClickSpark.svelte';
	import CountUp from '../lib/svelte-bits/CountUp.svelte';
	import { checkout } from './checkout/store.svelte';
	import AmountGrid from './checkout/AmountGrid.svelte';
	import MethodList from './checkout/MethodList.svelte';
	import OrderView from './checkout/OrderView.svelte';
	import DemoPanel from './checkout/DemoPanel.svelte';
	import JoinPrompt from './checkout/JoinPrompt.svelte';
	import { formatNumber } from '../../public/js/common/format.js';

	let busy = $state(false);
	let error = $state('');
	let methodsEl = $state<HTMLElement | null>(null);

	const price = $derived(checkout.selected ? checkout.priceFor(checkout.selected) : 0);
	const robux = $derived(checkout.selected ? checkout.selected.robuxAmount + checkout.bonusFor(checkout.selected) : 0);
	const methodName = $derived(checkout.methods.find((m) => m.id === checkout.method)?.title ?? '');
	const canPay = $derived(Boolean(checkout.selected && checkout.method && checkout.session === 'in' && checkout.phone === 'linked'));

	// On a phone the methods appear below the fold; bring them into view the
	// first time an amount is picked.
	let revealed = false;
	$effect(() => {
		if (!checkout.selected || revealed) return;
		revealed = true;
		tick().then(() => {
			if (window.matchMedia('(max-width: 1080px)').matches) methodsEl?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
		});
	});

	async function pay() {
		busy = true;
		error = '';
		try {
			await checkout.pay();
		} catch (e) {
			error = (e as Error).message;
		} finally {
			busy = false;
		}
	}

	onMount(() => {
		checkout.boot();
	});
</script>

<div class="lp-card">
	<header class="lp-card-head">
		<h2 id="checkout-title">Robux цэнэглэх</h2>
		{#if checkout.session === 'in'}
			<span class="lp-user">@{checkout.username}{#if checkout.demo}<em>демо</em>{/if}</span>
		{/if}
	</header>

	{#if checkout.order}
		<OrderView />
	{:else}
		<section class="lp-block" aria-labelledby="amount-label">
			<h3 class="lp-label" id="amount-label"><span>1</span>Хэдэн Robux авах вэ?</h3>
			<ClickSpark sparkColor={['#2f6bff', '#7fb0ff']} sparkCount={8} sparkSize={10} sparkRadius={24}>
				<AmountGrid />
			</ClickSpark>
		</section>

		{#if checkout.selected}
			<section class="lp-block" aria-labelledby="method-label" bind:this={methodsEl} transition:slide={{ duration: 260 }}>
				<h3 class="lp-label" id="method-label"><span>2</span>Цэнэглэх арга</h3>
				<MethodList />
			</section>

			<div class="lp-pay" transition:slide={{ duration: 260 }}>
				<div class="lp-pay-sum">
					<span class="lp-pay-robux">{formatNumber(robux)} Robux</span>
					<small>{methodName || 'Арга сонгоно уу'}</small>
				</div>
				<strong class="lp-pay-price"><CountUp to={price} from={0} duration={0.5} separator="," trigger="load" />₮</strong>
			</div>
			<button type="button" class="lp-cta" disabled={!canPay || busy} onclick={pay}>
				{busy ? 'Түр хүлээнэ үү…' : 'Төлөх'}
			</button>
			{#if error}<p class="lp-note is-error" role="alert">{error}</p>{/if}
		{/if}
	{/if}
</div>

<JoinPrompt />

{#if checkout.demo}<DemoPanel />{/if}
