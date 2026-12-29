<!-- Orders placed by username alone, which no account holds: this browser is
     the only place the buyer can find them again. -->
<script lang="ts">
	import { checkout, statusView, type Order } from './store.svelte';
	import { formatMnt, formatNumber, formatStoredDateTime } from '../../../public/js/common/format.js';
	import { paymentLabel } from '../../../public/js/storefront/order-status-view.js';

	let refreshing = $state(false);
	async function refresh() {
		refreshing = true;
		await checkout.loadGuestOrders();
		refreshing = false;
	}
	function show(order: Order) {
		checkout.openGuestOrder(order);
		document.getElementById('checkout-title')?.scrollIntoView({ behavior: 'smooth', block: 'center' });
	}
</script>

<section class="lp-mine" id="my-orders" aria-labelledby="my-orders-title">
	<header>
		<h3 id="my-orders-title">Энэ хөтчийн захиалгууд</h3>
		<button type="button" class="lp-link" onclick={refresh} disabled={refreshing}>{refreshing ? 'Шинэчилж байна…' : 'Шинэчлэх'}</button>
	</header>
	<ul>
		{#each checkout.guestOrders as order (order.id)}
			{@const view = statusView(order.status, order.method, order.completedAt, order.refundRequestedAt)}
			{@const payment = paymentLabel(order.status)}
			<li>
				<button type="button" onclick={() => show(order)} aria-current={checkout.order?.id === order.id}>
					<span class="lp-mine-top"><strong>@{order.recipient?.username}</strong><b>{formatMnt(order.amountMnt)}</b></span>
					<span>{order.method === 'fruit' ? order.productName : `${formatNumber(order.robux)} Robux`} · {order.reference}</span>
					<span class="lp-mine-states">
						<i class:is-ok={payment === 'Төлсөн'}>{payment}</i>
						{#if payment === 'Төлсөн'}<i class:is-ok={order.status === 'completed'}>{view.label}</i>{/if}
						{#if order.createdAt}<time>{formatStoredDateTime(order.createdAt)}</time>{/if}
					</span>
				</button>
			</li>
		{/each}
	</ul>
	<p>Захиалгууд зөвхөн энэ хөтөч дээр, сүүлд орсноос хойш 30 хоног харагдана. Хөтчийн түүхээ цэвэрлэх эсвэл аккаунтаас гарвал жагсаалт алга болно. Захиалга өөрөө цуцлагдахгүй тул ID-гаа хадгалаарай.</p>
</section>
