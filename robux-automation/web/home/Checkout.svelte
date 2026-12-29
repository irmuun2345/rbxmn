<!-- The whole top-up on one card: how much / how (methods appear once an
     amount is picked, already checked against the account) / pay / track. -->
<script lang="ts">
	import { onMount, tick } from 'svelte';
	import { slide } from 'svelte/transition';
	import FruitShop from './checkout/FruitShop.svelte';
	import { formatMnt } from '../../public/js/common/format.js';
	import { vipView } from '../../public/js/common/vip.js';
	import { checkout } from './checkout/store.svelte';
	import AmountGrid from './checkout/AmountGrid.svelte';
	import MethodList from './checkout/MethodList.svelte';
	import GuestOrders from './checkout/GuestOrders.svelte';
	import OrderView from './checkout/OrderView.svelte';
	import JoinPrompt from './checkout/JoinPrompt.svelte';
	import GamePrompt from './checkout/GamePrompt.svelte';
	import { formatNumber } from '../../public/js/common/format.js';

	let busy = $state(false);
	let error = $state('');
	let methodsEl = $state<HTMLElement | null>(null);

	const price = $derived(checkout.selected ? checkout.priceFor(checkout.selected) : 0);
	const robux = $derived(checkout.selected ? checkout.selected.robuxAmount + checkout.bonusFor(checkout.selected) : 0);
	const chosen = $derived(checkout.methods.find((m) => m.id === checkout.method));
	const group = $derived(checkout.access?.group);
	const vip = $derived(checkout.vip ? vipView(checkout.vip) : null);
	const days = $derived(group?.requiredDays ?? 14);
	const listed = $derived(Boolean(checkout.selected && checkout.session === 'in' && checkout.phone === 'linked' && checkout.accessState === 'ready'));
	const canPay = $derived(Boolean(checkout.selected && chosen?.available && (checkout.fruit || checkout.accessState === 'ready')
		&& checkout.session === 'in' && checkout.phone === 'linked'
		&& (checkout.method !== 'robux_send' || checkout.access?.send.friend)
		&& (checkout.method !== 'gamepass' || !checkout.access?.pending.universeIds?.length || checkout.universeId)));
	async function switchAccount() {
		error = '';
		try { await checkout.switchAccount(); } catch(e) { error = (e as Error).message; }
	}

	async function logOut() {
		error = '';
		try { await checkout.logOut(); } catch(e) { error = (e as Error).message; }
	}

	// On a phone the methods appear below the fold; bring them into view the
	// first time an amount is picked.
	let revealed = false;
	$effect(() => {
		if (!checkout.selected || revealed || document.activeElement?.tagName === 'INPUT') return;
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
			if (checkout.order) checkout.orderError = (e as Error).message;
			else error = (e as Error).message;
		} finally {
			busy = false;
		}
	}

	onMount(() => {
		checkout.boot().then(tick).then(() => {
			if (location.hash === '#my-orders') document.getElementById('my-orders')?.scrollIntoView({ block: 'center' });
		});
	});
</script>

<svelte:window onpageshow={(e) => { if(e.persisted) location.reload(); }} />
<div class="lp-card" class:has-selection={checkout.selected && !checkout.order}>
	<header class="lp-card-head">
		<h2 id="checkout-title">{checkout.order?.method === 'fruit' || (!checkout.order && checkout.shop === 'fruit') ? 'Blox Fruits' : 'Robux цэнэглэх'}</h2>
		{#if checkout.session === 'in'}
			<div class="lp-account">
				<button class="lp-user" type="button" disabled={busy || checkout.switching} onclick={switchAccount}>
					@{checkout.username} <u>Солих</u>
				</button>
				<button class="lp-logout" type="button" disabled={busy || checkout.switching} onclick={logOut}>Гарах</button>
			</div>
		{/if}
	</header>

	{#if error}<p class="lp-note is-error" role="alert">{error} <button class="lp-link" onclick={()=>location.reload()}>Шинэчлэх</button></p>{/if}
	{#if checkout.notice && !checkout.order}<p class="lp-note" role="status">✓ {checkout.notice}</p>{/if}
	{#if checkout.opening}
		<div class="lp-opening" role="status">
			<span class="lp-spinner is-large" aria-hidden="true"></span>
			<strong>Төлбөрийн хуудас руу шилжиж байна…</strong>
			<p>Түр хүлээнэ үү. Энэ цонхыг хааж болохгүй.</p>
		</div>
	{:else if checkout.order}
		<OrderView />
	{:else}
		<div class="shop-switch" role="group" aria-label="Бүтээгдэхүүн">
			<button aria-pressed={checkout.shop==='robux'} disabled={busy} onclick={()=>checkout.changeShop('robux')}><span class="lp-rbx" aria-hidden="true"></span> Robux</button>
			<button aria-pressed={checkout.shop==='fruit'} disabled={busy} onclick={()=>checkout.changeShop('fruit')}>Blox Fruits</button>
		</div>
		{#if checkout.shop==='fruit'}
			<FruitShop />
		{:else}
			<AmountGrid />
		{#if !checkout.selected}
			<div class="lp-steps">
				<div><b>2</b><span><strong>Аккаунт, хүргэлтээ шалгана</strong><small>Нэрээ бичих эсвэл Roblox-оор нэвтэрч, хэзээ орохыг төлөхөөсөө өмнө харна.</small></span></div>
				<div><b>3</b><span><strong>Төлөөд явцаа хянана</strong><small>QPay эсвэл банкны апп. Баримт илгээх шаардлагагүй.</small></span></div>
			</div>
		{/if}
		<!-- Once the methods are listed, each one carries its own wait. -->
		{#if !listed}
		<div class="lp-timing" aria-live="polite">
			{#if !checkout.selected}
				<div class="pending-time"><b>5 хоног</b><span><strong>Энгийн цэнэглэлт (Pending Robux)</strong> · Game Pass зарагдсанаас хойш ойролцоогоор 5 хоногийн дараа ашиглана.</span></div>
			{/if}
			<div class="vip-time" class:is-open={vip?.tone === 'open'} class:is-blocked={vip?.tone === 'blocked'}>
				<b>{vip?.badge ?? `VIP ${days} хоног`}</b><span>
				{#if group?.enabled === false}
					VIP цэнэглэлт одоогоор идэвхгүй байна.
				{:else if checkout.vipState === 'checking' && !vip}
					Таны VIP эрхийг шалгаж байна…
				{:else if vip}
					<strong>{vip.title}</strong> {vip.text}
					{#if checkout.vip?.status === 'not_member' && checkout.vip.groupUrl}
						<button type="button" class="lp-link" onclick={() => checkout.joinGroup()}>Группд нэгдэх</button>
					{/if}
					{#if checkout.vip?.status === 'not_member' || checkout.vip?.status === 'unknown'}
						<button type="button" class="lp-link" disabled={checkout.vipState === 'checking'} onclick={() => checkout.loadVip()}>{checkout.vipState === 'checking' ? 'Шалгаж байна…' : 'Дахин шалгах'}</button>
					{/if}
				{:else}
					<strong>Админы оролцоогүй шууд цэнэглэлт.</strong> Манай группт {days} хоног гишүүн байсан, Roblox зөвшөөрсөн аккаунтад нээлттэй.
					{#if checkout.vipState === 'error'}
						<button type="button" class="lp-link" onclick={() => checkout.loadVip()}>Таны эрхийг шалгаж чадсангүй. Дахин шалгах</button>
					{/if}
				{/if}
			</span></div>
		</div>
		{/if}
		{/if}
		{#if checkout.selected}
			<section class="lp-block" aria-labelledby="method-label" bind:this={methodsEl} transition:slide={{ duration: 260 }}>
				<h3 class="lp-label" id="method-label"><span>2</span>Хүлээн авах арга</h3>
				<MethodList />
			</section>

			{#if listed || canPay}
				<div class="lp-pay">
					<div class="lp-pay-sum">
						<span class="lp-pay-robux">{checkout.fruit?.title || formatNumber(robux)+' Robux'}</span>
						<small>@{checkout.username}{chosen ? ` · ${chosen.eta}` : ''}</small>
					</div>
					<strong class="lp-pay-price">{formatMnt(price)}</strong>
				</div>
				{#if checkout.gateway}
					<button type="button" class="lp-cta" disabled={busy || checkout.switching || !canPay} onclick={pay}>
						{checkout.preparing ? 'Game Pass бэлдэж, шалгаж байна…' : busy ? 'Түр хүлээнэ үү…' : 'Үргэлжлүүлэх'}
					</button>
					<small class="lp-channel">{checkout.wire ? 'QPay · QR код · Банкны апп — Wire' : 'QPay · Банкны апп · Карт — Bonum'}</small>
				{:else}
					<p class="lp-note is-error">Онлайн төлбөр түр идэвхгүй байна. <button class="lp-link" onclick={()=>checkout.loadContact()}>Дахин шалгах</button></p>
				{/if}
			{/if}
		{/if}
	{/if}
	{#if checkout.guestOrders.length}<GuestOrders />{/if}
	<div class="lp-self">
		{#if checkout.session === 'in' || !checkout.guestOrders.length}<a href="/app#orders">Миний захиалга</a>{/if}
		{#if !(checkout.order ? checkout.order.method === 'fruit' : checkout.shop === 'fruit')}
		<details><summary>Төлсөн ч Robux ороогүй бол яах вэ?</summary>
			<p>Мөнгө суутгагдсан бол дахин төлөхгүйгээр «Миний захиалга» хэсэгт төлөвөө шалгаарай. Game Pass зарагдсан бол <a href="https://www.roblox.com/transactions" target="_blank" rel="noopener noreferrer">Roblox / My Transactions</a> хэсгээс Pending Robux-аа харна. VIP эрх нь өмнөх Pending хугацааг богиносгохгүй.</p>
		</details>
		{/if}
	</div>
</div>

<JoinPrompt />
<GamePrompt {pay} />
