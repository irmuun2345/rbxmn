<!-- Signed out, with an amount chosen: one button to buy, then the two ways to
     do it. They type a username, which is delivered to automatically if our
     group can pay it and by an admin if not, or they sign in with Roblox.
     Roblox signs in nobody under 13. -->
<script lang="ts">
	import { slide } from 'svelte/transition';
	import { ADMIN_REPLY } from '../../../public/js/storefront/order-status-view.js';
	import { formatMnt, formatNumber } from '../../../public/js/common/format.js';
	import { checkout } from './store.svelte';

	let open = $state(Boolean(checkout.guestName));
	let name = $state(checkout.guestName);
	let busy = $state<'' | 'check' | 'roblox'>('');
	let adminError = $state('');
	let signInError = $state('');

	const check = $derived(checkout.guestCheck);
	// Why it is not automatic, in the buyer's terms. The detail stays with us.
	const why = $derived.by(() => {
		const vip = check?.vip;
		if (!vip) return '';
		const admin = checkout.guestManual;
		const instead = admin ? 'Админаар цэнэглүүлж болно.' : 'Одоогоор энэ аккаунтыг цэнэглэх боломжгүй байна.';
		if (vip.status === 'waiting') return `VIP шууд цэнэглэлтэд ойролцоогоор ${vip.daysRemaining} хоног үлдсэн. ${instead}`;
		if (vip.status === 'not_member') return `Энэ аккаунт манай Roblox группт байхгүй тул VIP шууд цэнэглэлт боломжгүй. ${instead}`;
		if (vip.status === 'restricted') return `Roblox энэ аккаунтад группээс Robux авахыг одоогоор зөвшөөрөхгүй байна. ${instead}`;
		if (vip.status === 'off') return `VIP шууд цэнэглэлт одоогоор идэвхгүй байна. ${instead}`;
		if (vip.status === 'low_balance') return admin
			? 'Энэ дүнг одоогоор шууд цэнэглэх боломжгүй байна. Дүнгээ багасгах, дараа дахин шалгах эсвэл админаар цэнэглүүлж болно.'
			: 'Энэ дүнг одоогоор цэнэглэх боломжгүй байна. Дүнгээ багасгах эсвэл дараа дахин шалгана уу.';
		return admin
			? 'Шууд цэнэглэх боломжтой эсэхийг одоогоор шалгаж чадсангүй. Дахин шалгах эсвэл админаар цэнэглүүлэх боломжтой.'
			: 'Шууд цэнэглэх боломжтой эсэхийг одоогоор шалгаж чадсангүй. Түр хүлээгээд дахин шалгана уу.';
	});

	async function run(work: () => Promise<unknown>) {
		if (busy) return;
		busy = 'check';
		adminError = '';
		try {
			await work();
			name = checkout.guestName || name;
		} catch (e) {
			// Once there is an order, its own screen is showing instead of this.
			if (checkout.order) checkout.orderError = (e as Error).message;
			else adminError = (e as Error).message;
		} finally {
			busy = '';
		}
	}
	function submit(event: SubmitEvent) {
		event.preventDefault();
		run(() => checkout.findGuest(name.trim()));
	}

	async function signIn() {
		if (busy) return;
		busy = 'roblox';
		signInError = '';
		try {
			if (!await checkout.signIn()) busy = '';
		} catch (e) {
			signInError = (e as Error).message;
			busy = '';
		}
	}
</script>

<!-- Back from Roblox with the browser's Back button. -->
<svelte:window onpageshow={(event) => { if (event.persisted) busy = ''; }} />

{#if !open}
	<button type="button" class="lp-cta lp-buy" onclick={() => (open = true)}>Худалдан авах, үргэлжлүүлэх</button>
{:else}
	<div class="lp-ways" transition:slide={{ duration: 220 }}>
		<form class="lp-way" onsubmit={submit}>
			<div class="lp-method-head"><strong>{checkout.fruit ? 'Нэрээ бичээд захиалах' : 'Нэрээ бичээд цэнэглүүлэх'}</strong><span class="lp-method-tag">Нэвтрэх шаардлагагүй</span></div>
			{#if checkout.contactUrl && checkout.gateway}
				<label for="guest-name">Roblox username (@-тэй нэр)</label>
				<input id="guest-name" class="lp-input" type="text" bind:value={name} oninput={() => checkout.forgetGuestCheck()} placeholder="Жишээ нь Builderman" maxlength="21" required
					autocomplete="off" autocapitalize="none" autocorrect="off" spellcheck="false" aria-describedby="guest-note" disabled={Boolean(busy)} />
				<label for="guest-phone">Утасны дугаар</label>
				<input id="guest-phone" class="lp-input" type="tel" inputmode="numeric" bind:value={checkout.guestPhone} placeholder="99112233" pattern="[0-9]{'{8}'}" maxlength="8" required
					title="8 оронтой дугаар" autocomplete="tel-national" aria-describedby="guest-phone-note" disabled={Boolean(busy)} />
				<p id="guest-phone-note" class="lp-phone-why">Захиалгын талаар холбогдох шаардлага гарвал хэрэглэнэ. Зөвхөн админ харна.</p>
				{#if !check}
					<p id="guest-note" class="lp-way-wait">
						{#if checkout.fruit}<span aria-hidden="true">⚠️</span> Төлсний дараа кодоо Facebook хуудсанд илгээнэ. {ADMIN_REPLY}
						{:else if !checkout.guestManual}Одоогоор зөвхөн VIP эрхтэй аккаунтыг цэнэглэж байна. Төлбөр баталгаажмагц Robux шууд орно.
						{:else}VIP эрхтэй аккаунт бол Robux шууд орно. Бусад үед админ цэнэглэнэ. <span aria-hidden="true">⚠️</span> {ADMIN_REPLY}{/if}
					</p>
				{/if}
				<div class="lp-found-live" aria-live="polite">
				{#if busy === 'check'}
					<p class="lp-check"><span class="lp-spinner" aria-hidden="true"></span> Хүлээн авах аккаунтыг шалгаж байна…</p>
				{:else if check}
					<div class="lp-found">
						{#if check.user.avatar}<img src={check.user.avatar} alt="" width="52" height="52" />{/if}
						<div><strong>@{check.user.username}</strong>{#if check.user.displayName && check.user.displayName !== check.user.username}<small>{check.user.displayName}</small>{/if}
						<small>{formatNumber(check.robux)} Robux · {formatMnt(check.amountMnt)}</small></div>
					</div>
					{#if checkout.guestNote}<p class="lp-note is-error">{checkout.guestNote}</p>{/if}
					{#if check.vip.status === 'ready'}
						<p class="lp-note is-vip">VIP шууд цэнэглэлт боломжтой. Төлбөр баталгаажмагц Robux-ыг @{check.user.username} хаягт автоматаар илгээнэ.</p>
					{:else}
						<p class="lp-note">{why}</p>
					{/if}
				{/if}
				</div>
				{#if adminError}<p class="lp-note is-error" role="alert">{adminError}</p>{/if}
				{#if !check || busy === 'check'}
					<button type="submit" class="lp-cta" disabled={Boolean(busy) || !name.trim() || !checkout.guestPhone.trim()}>{busy === 'check' ? 'Шалгаж байна…' : 'Үргэлжлүүлэх'}</button>
				{:else if check.vip.status === 'ready'}
					<button type="button" class="lp-cta" onclick={() => run(() => checkout.buyForGuest('group'))}>Шууд цэнэглүүлэх</button>
				{:else}
					{#if checkout.guestManual}
						<button type="button" class="lp-cta" onclick={() => run(() => checkout.buyForGuest('manual'))}>Админаар цэнэглүүлэх</button>
						<small class="lp-way-after">Кодоо Facebook хуудсанд илгээнэ. {ADMIN_REPLY}</small>
					{/if}
					{#if check.vip.status === 'not_member' && check.vip.groupUrl}
						<!-- For next time: it does not change this order. -->
						<div class="lp-join">
							<p><b>Дараагийн удаа шууд авах уу?</b> @{check.user.username} аккаунтаараа группд нэгдээрэй. {check.vip.requiredDays ?? 14} хоног гишүүн байсны дараа VIP эрх нээгдэх боломжтой.</p>
							<div>
								<a class="lp-ghost" href={check.vip.groupUrl} target="_blank" rel="noopener">Группд нэгдэх</a>
								<button type="button" class="lp-ghost" onclick={() => run(() => checkout.recheckGuest())}>Дахин шалгах</button>
							</div>
						</div>
					{:else if ['unknown', 'low_balance', 'not_member'].includes(check.vip.status)}
						<button type="button" class="lp-ghost lp-wide" onclick={() => run(() => checkout.recheckGuest())}>Дахин шалгах</button>
					{/if}
				{/if}
			{:else}
				<p class="lp-note is-error">Одоогоор боломжгүй байна. <button type="button" class="lp-link" onclick={() => checkout.loadContact()}>Дахин шалгах</button></p>
			{/if}
		</form>
		<div class="lp-way">
			<div class="lp-method-head"><strong>{checkout.fruit ? 'Roblox-оор нэвтэрч захиалах' : 'Өөрөө автоматаар цэнэглэх'}</strong><span class="lp-method-tag">13+</span></div>
			<p>{checkout.fruit ? 'Захиалгаа аккаунтдаа хадгална.' : 'Roblox аккаунтаа холбож, цэнэглэлтээ өөрөө хийнэ.'} 13-аас доош насны аккаунтыг Roblox нэвтрүүлдэггүй.</p>
			<button type="button" class="lp-ghost lp-wide" onclick={signIn} disabled={Boolean(busy)}>{busy === 'roblox' ? 'Roblox руу шилжиж байна…' : 'Roblox аккаунтаа холбох'}</button>
			<p class="lp-fine">Нууц үг шаардахгүй — Roblox-ийн албан ёсны нэвтрэлт.</p>
			{#if signInError}<p class="lp-note is-error" role="alert">{signInError}</p>{/if}
		</div>
	</div>
{/if}
