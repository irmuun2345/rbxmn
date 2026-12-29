<!-- Opened by «Төлөх» when the buyer is not in our Roblox group: payment
     waits until they have joined. The server accepts the join request on the
     retry. -->
<script lang="ts">
	import { checkout } from './store.svelte';

	let dialog = $state<HTMLDialogElement | null>(null);
	let busy = $state(false);
	let error = $state('');

	$effect(() => {
		if (!dialog) return;
		if (checkout.joinPrompt && !dialog.open) dialog.showModal();
		if (!checkout.joinPrompt && dialog.open) dialog.close();
	});

	async function proceed() {
		busy = true;
		error = '';
		try {
			await checkout.openPayment();
		} catch (e) {
			error = (e as Error).message;
		} finally {
			busy = false;
		}
	}
</script>

<svelte:window onfocus={() => checkout.returnedFromGroup()} />
<svelte:document onvisibilitychange={() => checkout.returnedFromGroup()} />

<dialog class="lp-modal" bind:this={dialog} onclose={() => {checkout.closeJoinPrompt();error='';}} aria-labelledby="join-title">
	<h3 id="join-title">Манай группд нэгдэнэ үү</h3>
	<p><b>@{checkout.username}</b> аккаунтаар Roblox дээр <b>Join</b> дарна уу. Нэгдмэгц энэ хуудас өөрөө мэдээд төлбөр рүү шилжинэ. Дараа нь Roblox-ийн цонхоо хаахад болно.</p>
	<p>Энэ захиалгаа одоо төлж болно. Группт 14 хоног гишүүн байсны дараа VIP эрх нээгдэх боломжтой.</p>
	{#if checkout.watchingJoin && !checkout.confirmingJoin}
		<p class="lp-join-wait" role="status"><span class="lp-spinner" aria-hidden="true"></span> Таныг группд нэгдэхийг хүлээж байна…</p>
	{/if}
	{#if !checkout.confirmingJoin && (checkout.joinPrompt?.error || error)}
		<p class="lp-note is-error" role="alert">{checkout.joinPrompt?.error || error}</p>
	{/if}
	<button type="button" class="lp-cta" onclick={() => checkout.joinGroup()}>{checkout.watchingJoin ? 'Группийн хуудсыг дахин нээх' : 'Группд нэгдэх'}</button>
	<button type="button" class="lp-ghost lp-wide" onclick={proceed} disabled={busy || checkout.confirmingJoin}>{busy || checkout.confirmingJoin ? 'Шалгаж байна…' : 'Нэгдсэн, үргэлжлүүлэх'}</button>
	<button type="button" class="lp-link" onclick={() => checkout.closeJoinPrompt()}>Хаах</button>
</dialog>
