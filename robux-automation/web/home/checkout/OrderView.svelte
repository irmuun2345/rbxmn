<!-- After «Төлөх»: the order code, what is owed, and a live track until the
     Robux land. -->
<script lang="ts">
	import { checkout, statusView } from './store.svelte';
	import { formatMnt, formatNumber } from '../../../public/js/common/format.js';
	import { ART } from '../art';

	const STAGES = ['Захиалга', 'Төлбөр', 'Хүргэлт', 'Дууссан'];
	const NAMES = { group: 'Шууд цэнэглэлт', robux_send: 'Админтай холбогдож шууд цэнэглэх', gamepass: 'Энгийн цэнэглэлт' } as const;
	const PAYABLE = ['awaiting_payment', 'payment_rejected'];
	// Paid, not yet delivered: an admin-delivered order needs its code sent to us.
	const PAID = ['payment_submitted', 'under_review', 'payment_approved', 'fulfillment_pending', 'fulfillment_processing'];

	let busy = $state(false);
	let error = $state('');
	let copied = $state(false);

	const order = $derived(checkout.order!);
	const view = $derived(statusView(order.status));
	const done = $derived(order.status === 'completed');
	// statusView: 2 awaiting payment, 3 checking, 4 approved/delivering, 5 done.
	const stage = $derived((view.step || 2) <= 3 ? 2 : Math.min(4, view.step - 1));
	const pendingWait = $derived(order.method === 'gamepass' && order.status === 'fulfillment_pending');
	const failed = $derived(order.status === 'payment_rejected' || order.status === 'failed');
	const art = $derived(done ? ART.success : pendingWait ? ART.pending : failed ? ART.error : ART.waiting);
	const contactAdmin = $derived(order.method === 'robux_send' && PAID.includes(order.status));

	async function pay() {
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

	async function copy() {
		try {
			await navigator.clipboard.writeText(order.reference);
			copied = true;
			setTimeout(() => (copied = false), 1500);
		} catch {
			/* the code is on screen anyway */
		}
	}
</script>

<div class="lp-order">
	<div class="lp-order-head" class:is-ok={done || pendingWait} class:is-bad={failed}>
		<img class="lp-order-art" src={art} alt="" width="1086" height="1448" />
		<div>
			<span class="lp-big">{formatNumber(order.robux)} <small>Robux</small></span>
			<span class="lp-pill">{NAMES[order.method]}</span>
		</div>
	</div>

	<ol class="lp-track" aria-label="Захиалгын явц" tabindex="-1">
		{#each STAGES as label, index}
			{@const n = index + 1}
			<li class:is-done={done || n < stage} class:is-active={!done && n === stage}>
				<span aria-hidden="true">{done || n < stage ? '✓' : n}</span>{label}
			</li>
		{/each}
	</ol>

	<div class="lp-status" class:is-ok={done || pendingWait} class:is-bad={failed} role="status" aria-live="polite">
		<strong>{pendingWait ? 'Pending-д орлоо' : view.label}</strong>
		<p>
			{#if pendingWait}
				Robux таны аккаунтад Pending-ээр орсон. Roblox-ийн дүрмээр 6–7 хоногийн дараа ашиглах боломжтой болно.
			{:else if order.status === 'payment_rejected'}
				{order.rejectionReason ? `Төлбөр татгалзсан: ${order.rejectionReason}.` : 'Төлбөр татгалзсан.'} Дахин төлнө үү.
			{:else if order.status === 'awaiting_payment'}
				QPay, банкны апп эсвэл картаар төлнө. Төлбөр автоматаар баталгаажна.
			{:else}
				{view.note || ''}
			{/if}
		</p>
	</div>

	<dl class="lp-receipt">
		<div><dt>Төлөх дүн</dt><dd>{formatMnt(order.amountMnt)}</dd></div>
		<div>
			<dt>Захиалгын код</dt>
			<dd><button type="button" class="lp-code" onclick={copy} aria-label="Код хуулах">{order.reference}<span>{copied ? '✓' : '⧉'}</span></button></dd>
		</div>
	</dl>

	{#if contactAdmin}
		<div class="lp-status is-ok lp-contact">
			<strong>✓ Төлбөр амжилттай</strong>
			<p>Захиалгын кодоо хуулаад манай Facebook хуудсанд илгээнэ үү. Админ шалгаад Robux-ыг тань шууд илгээнэ.</p>
			<button type="button" class="lp-ghost lp-wide" onclick={copy}>{copied ? '✓ Хуулсан' : `Код хуулах · ${order.reference}`}</button>
			{#if checkout.contactUrl}
				<a class="lp-cta" href={checkout.contactUrl} target="_blank" rel="noopener noreferrer">Facebook хуудас руу очих</a>
			{/if}
		</div>
	{/if}

	{#if PAYABLE.includes(order.status)}
		<button type="button" class="lp-cta" onclick={pay} disabled={busy}>{busy ? 'Нээж байна…' : `Төлөх · ${formatMnt(order.amountMnt)}`}</button>
	{/if}
	{#if error}<p class="lp-note is-error" role="alert">{error}</p>{/if}

	{#if view.terminal || pendingWait}
		<button type="button" class="lp-ghost lp-wide" onclick={() => checkout.startOver()}>Дахин цэнэглэх</button>
	{/if}
</div>
