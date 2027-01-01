<!-- "Pay now, an admin sets it up": offered when the bot cannot see the buyer's
     game pass, or when they cannot finish the game steps themselves. -->
<script lang="ts">
	import { ADMIN_REPLY } from '../../public/js/storefront/order-status-view.js';
	import { PENDING_WAIT } from '../../public/js/storefront/confirm-topup.js';

	let { open, reason = null, choose, close }: {
		open: boolean;
		/** Why the pass could not be made or bought, when we have tried. */
		reason?: string | null;
		/** Goes on to the payment for an admin-delivered order. */
		choose: () => Promise<unknown>;
		close: () => void;
	} = $props();

	let dialog = $state<HTMLDialogElement | null>(null);
	let busy = $state(false);
	let error = $state('');

	$effect(() => {
		if (!dialog) return;
		if (open && !dialog.open) {
			error = '';
			busy = false;
			dialog.showModal();
		}
		if (!open && dialog.open) dialog.close();
	});

	async function go() {
		busy = true;
		error = '';
		try {
			await choose();
		} catch (e) {
			error = (e as Error).message;
		} finally {
			busy = false;
		}
	}
</script>

<dialog bind:this={dialog} onclose={close} aria-labelledby="admin-setup-title">
	<h3 id="admin-setup-title">Админаар тохируулуулах уу?</h3>
	<p>{reason ?? 'Тоглоомоо өөрөө бэлдэж чадахгүй бол админ хийж өгнө.'} Та одоо төлчихөөд үлдсэнийг админд даатгаж болно.</p>
	<ol>
		<li>Одоо төлбөрөө төлнө.</li>
		<li>Захиалгын кодоо манай Facebook хуудсанд (Cyraph Studios) эсвэл support@rbx.mn хаягаар илгээнэ.</li>
		<li>Админ тоглоом, Game Pass-ийг тань тохируулна.</li>
	</ol>
	<p class="wait"><span aria-hidden="true">⚠️</span> <b>Хариу:</b> {ADMIN_REPLY}<br><b>Robux:</b> {PENDING_WAIT}</p>
	{#if error}<p class="error" role="alert">{error}</p>{/if}
	<button type="button" class="main" onclick={go} disabled={busy}>{busy ? 'Түр хүлээнэ үү…' : 'Тийм, одоо төлөх'}</button>
	<button type="button" class="back" onclick={close} disabled={busy}>Буцах</button>
</dialog>

<style>
	dialog {
		box-sizing: border-box;
		width: min(420px, calc(100vw - 1.5rem));
		max-height: calc(100dvh - 1.5rem);
		margin: auto;
		padding: 1.2rem;
		border: 1px solid var(--lp-line, #dbe6ff);
		border-radius: 22px;
		background: #fff;
		color: var(--lp-ink, #1b2a4a);
		box-shadow: 0 40px 80px -30px rgba(31, 79, 216, 0.5);
		overflow-y: auto;
	}
	dialog[open] { display: grid; gap: 0.8rem; }
	dialog::backdrop { background: rgba(27, 42, 74, 0.35); backdrop-filter: blur(4px); }
	h3 { margin: 0; font-size: 1.2rem; font-weight: 900; }
	p { margin: 0; color: var(--lp-muted, #5f6f91); font-size: 0.93rem; font-weight: 600; line-height: 1.5; }
	ol { display: grid; gap: 0.45rem; margin: 0; padding-left: 1.3rem; font-size: 0.93rem; font-weight: 750; line-height: 1.45; }
	.wait { padding: 0.65rem 0.8rem; border-radius: 12px; background: var(--lp-orange-soft, #fff1e3); color: #8a4b0f; font-weight: 700; }
	.error { color: #b42318; font-weight: 700; }
	button { min-height: 48px; margin: 0; border: 0; border-radius: 16px; font: inherit; font-weight: 900; cursor: pointer; }
	button:focus-visible { outline: 3px solid var(--lp-line-strong, #b9ccff); outline-offset: 2px; }
	.main { background: var(--lp-blue, #2f6bff); color: #fff; }
	.main:hover { background: var(--lp-blue-deep, #1f4fd8); }
	.main:disabled { background: #b9ccff; cursor: default; }
	.back { background: var(--lp-blue-soft, #e8efff); color: var(--lp-blue-deep, #1f4fd8); }
</style>
