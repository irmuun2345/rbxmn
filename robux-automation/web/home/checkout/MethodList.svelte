<!-- The three recharge methods, after the amount is chosen. The account is
     checked automatically (group membership, Robux Send room); what the buyer
     cannot use yet is greyed out with the reason, and the best open one is
     picked for them. -->
<script lang="ts">
	import { checkout } from './store.svelte';
	import { ART } from '../art';

	let phone = $state('');
	let phoneError = $state('');
	let signInError = $state('');
	let busy = $state(false);

	async function signIn() {
		busy = true;
		signInError = '';
		try {
			await checkout.signIn();
		} catch (e) {
			signInError = (e as Error).message;
			busy = false;
		}
	}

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

	const showJoin = $derived(
		checkout.accessState === 'ready' && checkout.access && !checkout.access.group.unlocked && !checkout.access.group.member
	);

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

{#if checkout.session === 'out'}
	<div class="lp-gate">
		<p>Roblox аккаунтаараа нэвтэрмэгц таны боломжит цэнэглэлтийн аргууд автоматаар шалгагдана.</p>
		<button type="button" class="lp-cta" onclick={signIn} disabled={busy}>{busy ? 'Roblox руу шилжиж байна…' : 'Roblox-оор нэвтрэх'}</button>
		<p class="lp-fine">Нууц үг шаардахгүй — Roblox-ийн албан ёсны нэвтрэлт.</p>
		{#if signInError}<p class="lp-note is-error" role="alert">{signInError}</p>{/if}
	</div>
{:else if checkout.session === 'in' && checkout.phone === 'missing'}
	<form class="lp-gate" onsubmit={linkPhone}>
		<p>Утасны дугаараа нэг удаа холбоно уу.</p>
		<div class="lp-inline">
			<input class="lp-input" type="tel" inputmode="numeric" maxlength="8" placeholder="99112233" aria-label="Утасны дугаар" bind:value={phone} required />
			<button type="submit" class="lp-cta is-compact" disabled={busy}>Холбох</button>
		</div>
		{#if phoneError}<p class="lp-note is-error" role="alert">{phoneError}</p>{/if}
	</form>
{:else}
	<div class="lp-check" aria-live="polite">
		{#if checkout.accessState === 'checking'}
			<span class="lp-spinner" aria-hidden="true"></span> Таны аккаунтыг шалгаж байна…
		{:else if checkout.accessState === 'error'}
			<img class="lp-check-art" src={ART.alert} alt="" />
			Шалгаж чадсангүй. <button type="button" class="lp-link" onclick={() => checkout.checkAccess()}>Дахин шалгах</button>
		{:else if checkout.access}
			<span class="lp-ok" aria-hidden="true">✓</span>
			@{checkout.username} ·
			{checkout.access.group.unlocked
				? 'Шууд цэнэглэлт нээлттэй'
				: checkout.access.group.member
					? `Группийн гишүүн · ${checkout.access.group.daysRemaining} хоног үлдсэн`
					: 'Группд нэгдээгүй'}
		{/if}
	</div>

	<div class="lp-methods" role="radiogroup" aria-label="Цэнэглэх арга" aria-busy={checkout.accessState === 'checking'}>
		{#each checkout.methods as m, index (m.id)}
			{@const picked = checkout.method === m.id}
			<button
				type="button"
				role="radio"
				id={`method-${m.id}`}
				aria-checked={picked}
				aria-disabled={!m.available}
				tabindex={picked || (!checkout.method && m.available) ? 0 : -1}
				class="lp-method"
				class:is-picked={picked}
				class:is-off={checkout.accessState === 'ready' && !m.available}
				class:is-wait={checkout.accessState !== 'ready'}
				onclick={() => checkout.pick(m.id)}
				onkeydown={(event) => onKey(event, index)}
			>
				<span class="lp-method-head">
					<strong>{m.title}</strong>
					<span class="lp-method-tag">{m.tag}</span>
				</span>
				<span class="lp-method-eta">{m.eta}</span>
				<span class="lp-method-detail">{checkout.accessState === 'ready' && !m.available ? m.reason : m.detail}</span>
			</button>
		{/each}
	</div>

	{#if showJoin}
		<div class="lp-join">
			<img class="lp-join-art" src={ART.announce} alt="" width="1086" height="1448" />
			<div>
				<strong>Манай Roblox группд нэгдээрэй</strong>
				<p>Нэгдсэнээс хойш 14 хоногийн дараа <b>Шууд цэнэглэлт</b> нээгдэж, дараагийн цэнэглэлт тань шууд орно.</p>
			</div>
			<button type="button" class="lp-ghost" onclick={() => checkout.joinGroup()}>Группд нэгдэх ↗</button>
		</div>
	{/if}
{/if}
