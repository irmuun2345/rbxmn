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

<dialog class="lp-modal" bind:this={dialog} onclose={() => (checkout.joinPrompt = null)} aria-labelledby="join-title">
	<h3 id="join-title">Манай группд нэгдэнэ үү</h3>
	<p>Төлбөр төлөхийн өмнө манай Roblox группд нэгдэх шаардлагатай. «Группд нэгдэх» дараад Roblox дээр <b>Join</b> дарна уу, дараа нь энд буцаж ирээд «Нэгдсэн, үргэлжлүүлэх» дарна.</p>
	{#if checkout.joinPrompt?.error || error}
		<p class="lp-note is-error" role="alert">{checkout.joinPrompt?.error || error}</p>
	{/if}
	<button type="button" class="lp-cta" onclick={() => checkout.joinGroup()}>Группд нэгдэх ↗</button>
	<button type="button" class="lp-ghost lp-wide" onclick={proceed} disabled={busy}>{busy ? 'Шалгаж байна…' : 'Нэгдсэн, үргэлжлүүлэх'}</button>
	<button type="button" class="lp-link" onclick={() => (checkout.joinPrompt = null)}>Хаах</button>
</dialog>
