<!-- The three recharge methods, after the amount is chosen. The account is
     checked automatically (group membership, Robux Send room); what the buyer
     cannot use yet is greyed out with the reason, and the best open one is
     picked for them. -->
<script lang="ts">
	import { checkout } from './store.svelte';
	import { request } from '../../../public/js/common/api.js';
	import { ART } from '../art';
	import BuyGate from './BuyGate.svelte';
	import AdminHelp from '../../shared/AdminHelp.svelte';

	let checkingFriend = $state(false);
	let friendError = $state('');
	async function checkFriend() {
		const access = checkout.access;
		if (!access || checkingFriend) return;
		checkingFriend = true;
		friendError = '';
		try {
			const result = await request('/robux-send/status?checkFriend=1');
			access.send.friend = result.isFriend === true;
			if (!access.send.friend) friendError = 'Найзын хүсэлт хараахан батлагдаагүй байна.';
		} catch { friendError = 'Шалгаж чадсангүй. Дахин оролдоно уу.'; }
		finally { checkingFriend = false; }
	}

	let phone = $state('');
	let phoneError = $state('');
	let busy = $state(false);

	async function linkPhone(event: SubmitEvent) {
		event.preventDefault();
		busy = true;
		phoneError = '';
		try {
			await checkout.linkPhone(phone.trim());
		} catch (e) {
			phoneError = (e as Error).message;
		} finally {
			busy = false;
		}
	}

	function onKey(event: KeyboardEvent, index: number) {
		if (!['ArrowDown', 'ArrowUp', 'ArrowRight', 'ArrowLeft'].includes(event.key)) return;
		event.preventDefault();
		const open = checkout.methods.filter((m) => m.available);
		if (!open.length) return;
		const here = open.findIndex((m) => m.id === checkout.methods[index].id);
		const step = event.key === 'ArrowDown' || event.key === 'ArrowRight' ? 1 : -1;
		const next = open[(here + step + open.length) % open.length];
		checkout.pick(next.id);
		document.getElementById(`method-${next.id}`)?.focus();
	}
</script>

{#if checkout.session === 'unknown' || (checkout.session === 'in' && checkout.phone === 'unknown')}
	<p class="lp-check">Аккаунтаа шалгаж байна…</p>
{:else if checkout.session === 'out'}
	<BuyGate />
{:else if checkout.session === 'in' && checkout.phone === 'missing'}
	<form class="lp-gate" onsubmit={linkPhone}>
		<p>Утасны дугаараа нэг удаа холбоно уу. Захиалгын талаар холбогдох шаардлага гарвал хэрэглэнэ. Зөвхөн админ харна. Гэр бүлээрээ нэг дугаар ашиглаж болно.</p>
		<div class="lp-inline">
			<input class="lp-input" type="tel" inputmode="numeric" maxlength="8" placeholder="99112233" aria-label="Утасны дугаар" bind:value={phone} required />
			<button type="submit" class="lp-cta is-compact" disabled={busy}>Холбох</button>
		</div>
		{#if phoneError}<p class="lp-note is-error" role="alert">{phoneError}</p>{/if}
	</form>
{:else if checkout.fruit}
	<p class="lp-note">Төлсний дараа захиалгын кодоо манай Facebook хуудсанд илгээнэ үү. Оператор @{checkout.username} аккаунтад {checkout.fruit.title} жимсийг хүргэнэ.</p>
{:else if checkout.accessState !== 'ready'}
	<div class="lp-check" aria-live="polite">
		{#if checkout.accessState === 'error'}
			<img class="lp-check-art" src={ART.alert} alt="" />
			Шалгаж чадсангүй. <button type="button" class="lp-link" onclick={() => checkout.checkAccess()}>Дахин шалгах</button>
		{:else}
			<span class="lp-spinner" aria-hidden="true"></span> Таны аккаунтыг шалгаж байна…
		{/if}
	</div>
{:else}
	<div class="lp-methods" role="radiogroup" aria-label="Хүлээн авах арга">
		{#each checkout.methods as m, index (m.id)}
			{@const picked = checkout.method === m.id}
			<button
				type="button"
				role="radio"
				id={`method-${m.id}`}
				aria-checked={picked}
				disabled={checkout.paymentOpening || !m.available}
				tabindex={picked || (!checkout.method && m.available) ? 0 : -1}
				class="lp-method"
				class:is-picked={picked}
				class:is-off={!m.available}
				onclick={() => checkout.pick(m.id)}
				onkeydown={(event) => onKey(event, index)}
			>
				<span class="lp-method-head">
					<strong>{m.title}</strong>
					<span class="lp-method-tag">{m.tag}</span>
				</span>
				{#if m.available}<span class="lp-method-eta">{m.eta}</span>{/if}
				<span class="lp-method-detail">{m.available ? m.detail : m.reason}</span>
			</button>
			{#if m.id === 'group' && checkout.vip?.status === 'not_member'}
				<button type="button" class="lp-ghost lp-wide" onclick={() => checkout.joinGroup()}>Группд нэгдэх</button>
			{/if}
			{#if m.id === 'gamepass' && picked && checkout.contactUrl}
				<AdminHelp ask={() => checkout.askAdmin()} disabled={checkout.paymentOpening || checkout.preparing} />
			{/if}
		{/each}
	</div>
	{#if checkout.method === 'robux_send' && !checkout.access?.send.friend}
		<div class="lp-gate">
			<p>Roblox дээр манай илгээгчийг найзаар нэмээд энд буцаж ирнэ үү.</p>
			{#if checkout.access?.send.profileUrl}<a href={checkout.access.send.profileUrl} target="_blank" rel="noopener noreferrer">Найзаар нэмэх</a>{/if}
			<button class="lp-cta" disabled={checkingFriend} onclick={checkFriend}>{checkingFriend ? 'Шалгаж байна…' : 'Найз болсон эсэхийг шалгах'}</button>
			{#if friendError}<p class="lp-note is-error" role="alert">{friendError}</p>{/if}
		</div>
	{:else if checkout.needsGame}
		<div class="lp-gate">
			<p>Энэ арга таны өөрийн Roblox тоглоомоор дамждаг. «Үргэлжлүүлэх» дарахад зааврыг алхам алхмаар харуулна.</p>
		</div>
	{:else if checkout.method === 'gamepass' && (checkout.access?.pending.universeIds?.length || 0) > 1}
		<label>Game Pass үүсгэх тоглоом
			<select class="lp-input" bind:value={checkout.universeId}>
				<option value="">Тоглоомоо сонгоно уу</option>
				{#each checkout.access?.pending.universeIds || [] as id}<option value={id}>Тоглоом #{id}</option>{/each}
			</select>
		</label>
	{/if}
	{#if checkout.methods.some((m) => !m.available)}
		<button type="button" class="lp-link" onclick={() => checkout.checkAccess()}>Боломжит аргыг дахин шалгах</button>
	{/if}
{/if}
