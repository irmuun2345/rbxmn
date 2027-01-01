<!-- After «Төлөх»: the order code, what is owed, and a live track until the
     Robux land. -->
<script lang="ts">
	import { checkout, statusView } from './store.svelte';
	import { formatMnt, formatNumber, formatStoredDateTime } from '../../../public/js/common/format.js';
	import { ADMIN_REPLY, canCancel, canRequestRefund, paymentLabel, SENDING_TEXT } from '../../../public/js/storefront/order-status-view.js';
	import { vipView } from '../../../public/js/common/vip.js';
	import { PENDING_WAIT } from '../../../public/js/storefront/confirm-topup.js';
	import { fruitContact, supportEmail, supportMailto } from '../../../public/js/common/shop.mjs';
	import { ART } from '../art';

	const STAGES = ['Захиалга', 'Төлбөр', 'Хүргэлт', 'Дууссан'];
	const NAMES = { fruit: 'Blox Fruits · Оператор хүргэнэ', group: 'VIP · Шууд цэнэглэлт', robux_send: 'Админтай холбогдож шууд цэнэглэх', gamepass: 'Энгийн цэнэглэлт', manual: 'Админ тохируулж өгнө' } as const;
	const PAYABLE = ['awaiting_payment', 'payment_rejected'];
	// Paid, not yet delivered: an admin-delivered order needs its code sent to us.
	const PAID = ['payment_approved', 'fulfillment_pending', 'fulfillment_processing'];

	let busy = $state(false);
	let error = $state('');
	let copied = $state(false);
	let confirmId = $state<number | null>(null);
	let cancelId = $state<number | null>(null);

	const order = $derived(checkout.order!);
	const who = $derived(order.recipient?.username ?? checkout.username);
	const view = $derived(statusView(order.status, order.method, order.completedAt, order.refundRequestedAt));
	const done = $derived(order.status === 'completed');
	// statusView: 2 awaiting payment, 3 checking, 4 approved/delivering, 5 done.
	const stage = $derived((view.step || 2) <= 3 ? 2 : Math.min(4, view.step - 1));
	const pendingWait = $derived(order.method === 'gamepass' && done);
	const refund = $derived(order.status.startsWith('refund'));
	const cancelled = $derived(order.status === 'cancelled');
	const failed = $derived(order.status === 'payment_rejected' || order.status === 'failed');
	const art = $derived(pendingWait ? ART.pending : done ? ART.success : failed ? ART.error : ART.waiting);
	const moving = $derived(!done && !failed && !refund && !cancelled && (checkout.live || PAID.includes(order.status)));
	const fruit = $derived(order.method === 'fruit');
	const contactAdmin = $derived((fruit || ['robux_send', 'manual'].includes(order.method)) && PAID.includes(order.status));
	// The only place that asks anyone to join our group: once the money is in.
	const groupStep = $derived(!fruit && (done || PAID.includes(order.status)));
	const group = $derived(order.recipient ? checkout.guestGroup : checkout.vip);
	const guestGroupOrder = $derived(groupStep && order.recipient ? order.id : null);
	$effect(() => {
		if (guestGroupOrder !== null) checkout.loadGuestGroup(guestGroupOrder);
	});
	const facebook = $derived(fruit ? fruitContact : checkout.contactUrl);

	async function requestRefund() {
		if (busy || confirmId !== order.id) return;
		busy = true;
		error = '';
		try {
			await checkout.requestRefund(order);
		} catch (e) {
			error = (e as Error).message;
			await checkout.refreshOrder();
		} finally {
			confirmId = null;
			busy = false;
		}
	}

	async function cancel() {
		if (busy || cancelId !== order.id) return;
		busy = true;
		error = '';
		try {
			await checkout.cancelOrder(order);
		} catch (e) {
			error = (e as Error).message;
			await checkout.refreshOrder();
		} finally {
			cancelId = null;
			busy = false;
		}
	}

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

	async function handOver() {
		busy = true;
		error = '';
		try {
			await checkout.handToOperator();
		} catch (e) {
			error = (e as Error).message;
		} finally {
			busy = false;
		}
	}

	// A plain text file: opens on any phone and can be sent to us as it is.
	function save() {
		const text = ['rbx.mn захиалгын баримт', '', `Захиалгын ID: ${order.reference}`, `Хүлээн авагч: @${who}`,
			`Бүтээгдэхүүн: ${fruit ? order.productName : formatNumber(order.robux) + ' Robux'}`, `Дүн: ${formatMnt(order.amountMnt)}`,
			`Төлбөр: ${paymentLabel(order.status)}`, `Хүргэлт: ${view.label}`,
			...(order.createdAt ? [`Огноо: ${formatStoredDateTime(order.createdAt)}`] : [])].join('\r\n');
		const link = document.createElement('a');
		link.href = URL.createObjectURL(new Blob(['\uFEFF' + text], { type: 'text/plain;charset=utf-8' }));
		link.download = `${order.reference}.txt`;
		link.click();
		setTimeout(() => URL.revokeObjectURL(link.href), 10000);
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

<svelte:window onfocus={() => checkout.returnedFromGroup()} />
<svelte:document onvisibilitychange={() => checkout.returnedFromGroup()} />

<div class="lp-order">
	<div class="lp-order-head" class:is-fresh={checkout.justCompleted} class:is-ok={done || pendingWait} class:is-bad={failed}>
		<img class="lp-order-art" src={art} alt="" width="1086" height="1448" />
		<div>
			<span class="lp-big">{#if fruit}<small>{order.productName}</small>{:else}{formatNumber(order.robux)} <small>Robux</small>{/if}</span>
			<span class="lp-pill">{order.recipient && order.method === 'manual' ? 'Админ цэнэглэнэ' : NAMES[order.method]}</span>
		</div>
	</div>

	{#if contactAdmin}
		<div class="lp-status is-ok lp-contact" role="status">
			<strong>✓ Төлбөр амжилттай. Одоо кодоо илгээнэ үү</strong>
			<button type="button" class="lp-ghost lp-wide" onclick={copy}>{copied ? '✓ Хуулсан' : `ID хуулах · ${order.reference}`}</button>
			{#if facebook}
				<a class="lp-cta" href={facebook} target="_blank" rel="noopener noreferrer">Facebook · Cyraph Studios</a>
			{/if}
			<a class="lp-ghost lp-wide" href={supportMailto(order.reference)}>Имэйлээр илгээх · {supportEmail}</a>
			<p>{fruit ? `Оператор ${order.productName} жимсийг тоглоом дотор хүргэнэ.` : order.method === 'robux_send' ? 'Админ шалгаад 5–15 минутад Robux илгээнэ.' : ADMIN_REPLY + (order.recipient ? '' : ' Админ тоглоом, Game Pass-ийг тань тохируулна. ' + PENDING_WAIT)} Facebook нээгдэхгүй бол кодоо имэйлээр илгээнэ үү, эсвэл бид бүртгүүлсэн утсаар тань холбогдоно.</p>
		</div>
	{/if}

	{#if !refund && !cancelled}
	<ol class="lp-track" class:is-fresh={checkout.justCompleted} aria-label="Захиалгын явц" tabindex="-1">
		{#each STAGES as label, index}
			{@const n = index + 1}
			<li class:is-done={done || n < stage} class:is-active={!done && n === stage} class:is-next={moving && n === stage + 1}>
				<span aria-hidden="true">{done || n < stage ? '✓' : n}</span>{pendingWait && n === 4 ? 'Pending' : label}
			</li>
		{/each}
	</ol>
	{/if}

	{#if checkout.guestHold && order.status === 'awaiting_payment'}
		<div class="lp-status lp-contact" role="alert">
			<strong>Төлбөр аваагүй байна</strong>
			<p>Шууд цэнэглэх боломжтой эсэхийг одоогоор баталгаажуулж чадсангүй. {#if checkout.guestManual}Дахин шалгах эсвэл админаар цэнэглүүлэх боломжтой. {ADMIN_REPLY}{:else}Түр хүлээгээд дахин шалгана уу.{/if}</p>
			<button type="button" class="lp-ghost lp-wide" disabled={busy} onclick={pay}>{busy ? 'Шалгаж байна…' : 'Дахин шалгах'}</button>
			{#if checkout.guestManual}<button type="button" class="lp-cta" disabled={busy} onclick={handOver}>Админаар цэнэглүүлэх</button>{/if}
		</div>
	{:else if !contactAdmin}
	<div class="lp-status" class:is-ok={done || pendingWait} class:is-bad={failed} role="status" aria-live="polite">
		<strong>{#if checkout.live}<span class="lp-spinner" aria-hidden="true"></span>{/if}{checkout.confirmingPayment ? 'Төлбөрийг шалгаж байна' : checkout.live ? SENDING_TEXT.label : view.label}</strong>
		<p>
			{#if checkout.confirmingPayment}
				Төлбөрийн хариу хүлээж байна. Дахин төлөх шаардлагагүй, энэ хуудас өөрөө шинэчлэгдэнэ.
			{:else if checkout.live}
				{SENDING_TEXT.note}
			{:else if order.status === 'payment_rejected'}
				{order.rejectionReason ? `Төлбөр татгалзсан: ${order.rejectionReason}.` : 'Төлбөр татгалзсан.'} Дахин төлнө үү.
			{:else if order.status === 'awaiting_payment'}
				QPay QR код уншуулж эсвэл банкны аппаар төлнө. Мөнгө суутгагдсан бол дахин төлөхгүйгээр төлөвөө шалгаарай.
			{:else}
				{view.note || ''}
			{/if}
		</p>
		{#if checkout.live}<span class="lp-progress" aria-hidden="true"></span>{/if}
	</div>
	{/if}

	{#if pendingWait}
		<a href="https://www.roblox.com/transactions" target="_blank" rel="noopener noreferrer">Pending Robux шалгах</a>
	{/if}
	{#if groupStep && group?.isMember}
		<!-- A VIP order was only possible as a member: nothing to tell them. -->
		{#if order.method !== 'group'}
		{@const v = !order.recipient && checkout.vip ? vipView(checkout.vip) : null}
		<div class="lp-status is-ok lp-group" role="status">
			<strong>✓ {order.recipient ? `@${who} манай группд нэгдсэн байна` : 'Та манай группд нэгдсэн байна'}</strong>
			{#if v && v.tone !== 'blocked'}<p>{v.title} {v.text}</p>{/if}
		</div>
		{/if}
	{:else if groupStep && group}
		<div class="lp-status lp-group">
			<!-- Sending the code comes first for an order an admin delivers. -->
			<span class="lp-pill">{contactAdmin ? 'Дараагийн удаа шууд авах бол' : 'Дараагийн алхам'}</span>
			<strong>Манай Roblox группд нэгдээрэй</strong>
			<p><b>@{who}</b> аккаунтаар <b>Join</b> дарна уу. VIP эрхийн {group.requiredDays ?? 14} хоног яг нэгдсэн мөчөөс тоологдоно. Дараа нь Roblox зөвшөөрвөл цэнэглэлтээ 5 хоног хүлээхгүй, шууд авна.</p>
			{#if checkout.watchingJoin && !checkout.confirmingJoin}
				<p class="lp-join-wait" role="status"><span class="lp-spinner" aria-hidden="true"></span> Таныг группд нэгдэхийг хүлээж байна…</p>
			{/if}
			{#if checkout.groupError && !checkout.confirmingJoin}<p class="lp-note is-error" role="alert">{checkout.groupError}</p>{/if}
			<button type="button" class="lp-cta" onclick={() => checkout.joinGroup()}>{checkout.watchingJoin ? 'Группийн хуудсыг дахин нээх' : 'Группд нэгдэх'}</button>
			<button type="button" class="lp-ghost lp-wide" disabled={checkout.confirmingJoin} onclick={() => checkout.checkGroup()}>{checkout.confirmingJoin ? 'Шалгаж байна…' : 'Нэгдсэн, шалгах'}</button>
		</div>
	{:else if groupStep && !order.recipient && checkout.vipState === 'error'}
		<button type="button" class="lp-link" disabled={checkout.confirmingJoin} onclick={() => checkout.checkGroup()}>Группийн гишүүнчлэлээ шалгах</button>
	{/if}
	<dl class="lp-receipt">
		<div><dt>Хүлээн авагч</dt><dd>@{who}</dd></div>
		<div><dt>{order.status === 'refunded' ? 'Буцаасан дүн' : done || refund || PAID.includes(order.status) ? "Төлсөн дүн" : "Төлөх дүн"}</dt><dd>{formatMnt(order.amountMnt)}</dd></div>
		{#if order.createdAt}<div><dt>Огноо</dt><dd>{formatStoredDateTime(order.createdAt)}</dd></div>{/if}
		<div>
			<dt>Захиалгын ID</dt>
			<dd><button type="button" class="lp-code" onclick={copy} aria-label="Код хуулах">{order.reference}<span>{copied ? '✓' : '⧉'}</span></button></dd>
		</div>
	</dl>

	{#if order.recipient && paymentLabel(order.status) !== 'Төлөөгүй' && !cancelled}
		<button type="button" class="lp-link" onclick={save}>Баримт хадгалах</button>
		{#if !view.terminal}<p class="lp-note">Захиалга зөвхөн энэ хөтөч дээр, доорх «Энэ хөтчийн захиалгууд» хэсэгт харагдана.</p>{/if}
	{/if}

	{#if !checkout.statusError && canRequestRefund(order.status, order.method, order.reference)}
		{#if confirmId === order.id}
			<div class="lp-status" role="group" aria-label="Буцаалтын хүсэлт">
				<strong>{formatMnt(order.amountMnt)} буцаах хүсэлт илгээх үү?</strong>
				<p>Хүсэлт илгээвэл хүргэлт зогсоно. Оператор Game Pass аль хэдийн зарагдсан эсэхийг шалгана. Зарагдсан бол төлбөр буцаахгүй.</p>
				<button type="button" class="lp-ghost lp-wide" disabled={busy} onclick={requestRefund}>{busy ? 'Илгээж байна…' : 'Хүсэлт илгээх'}</button>
				<button type="button" class="lp-link" disabled={busy} onclick={()=>confirmId=null}>Болих</button>
			</div>
		{:else}
			<button type="button" class="lp-link" onclick={()=>confirmId=order.id}>Буцаалт хүсэх</button>
		{/if}
	{/if}
	{#if checkout.confirmingPayment}
		<button type="button" class="lp-link" onclick={() => (checkout.confirmingPayment = false)}>Төлбөр төлөөгүй бол энд дарна уу</button>
	{:else if !view.terminal && !checkout.live}
		<button class="lp-ghost lp-wide" disabled={checkout.checkingOrder} onclick={()=>checkout.refreshOrder()}>
			{checkout.checkingOrder ? 'Шалгаж байна…' : 'Төлөв шинэчлэх'}
		</button>
		<small class="lp-channel">Төлөв автоматаар шинэчлэгдэнэ.</small>
	{/if}
	{#if checkout.statusError}<p class="lp-note is-error" role="alert">{checkout.statusError} <button type="button" class="lp-link" onclick={()=>location.reload()}>Хуудас шинэчлэх</button></p>{/if}
	{#if checkout.orderError}<p class="lp-note is-error" role="alert">{checkout.orderError}</p>{/if}
	{#if PAYABLE.includes(order.status) && !checkout.statusError && !checkout.confirmingPayment && !checkout.guestHold}
		<button type="button" class="lp-cta" onclick={pay} disabled={busy}>{busy ? 'Нээж байна…' : `Төлөх · ${formatMnt(order.amountMnt)}`}</button>
	{/if}
	{#if canCancel(order.status) && !checkout.confirmingPayment}
		{#if cancelId === order.id}
			<div class="lp-status" role="group" aria-label="Захиалга цуцлах">
				<strong>Захиалгаа цуцлах уу?</strong>
				<p>Банкны апп дээр нээлттэй QPay төлбөр байвал бүү төлөөрэй.</p>
				<button type="button" class="lp-ghost lp-wide" disabled={busy} onclick={cancel}>{busy ? 'Цуцалж байна…' : 'Тийм, цуцлах'}</button>
				<button type="button" class="lp-link" disabled={busy} onclick={() => (cancelId = null)}>Болих</button>
			</div>
		{:else}
			<button type="button" class="lp-link" disabled={busy} onclick={() => (cancelId = order.id)}>Захиалга цуцлах</button>
		{/if}
	{/if}
	{#if error}<p class="lp-note is-error" role="alert">{error}</p>{/if}

	{#if !view.terminal && order.recipient && !checkout.confirmingPayment && !checkout.live}
		<button type="button" class="lp-link" onclick={() => checkout.startOver(true)}>Өөр аккаунтад захиалах</button>
	{/if}
	{#if view.terminal}
		<button type="button" class="lp-ghost lp-wide" onclick={() => checkout.startOver()}>{fruit ? 'Дахин захиалах' : 'Энэ аккаунтаа дахин цэнэглэх'}</button>
		<button type="button" class="lp-link" disabled={checkout.switching} onclick={async()=>{try{if(order.recipient) checkout.startOver(true); else await checkout.switchAccount();}catch(e){error=(e as Error).message;}}}>Өөр аккаунт цэнэглэх</button>
	{/if}
</div>
