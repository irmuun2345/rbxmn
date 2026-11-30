<!-- How much: 100 to 1,000 Robux up front, bigger packages one tap away. -->
<script lang="ts">
	import { checkout, type Package } from './store.svelte';
	import { formatMnt, formatNumber } from '../../../public/js/common/format.js';
	import { ART } from '../art';

	let more = $state(false);

	// A big package picked from a restored intent should not hide itself.
	$effect(() => {
		if (checkout.selected && checkout.selected.robuxAmount > 1000) more = true;
	});
</script>

{#snippet tile(pkg: Package)}
	{@const picked = pkg.id === checkout.selectedId}
	<button type="button" class="lp-tile" class:is-picked={picked} aria-pressed={picked} onclick={() => checkout.select(pkg.id)}>
		<span class="lp-tile-robux"><span class="lp-rbx" aria-hidden="true"></span>{formatNumber(pkg.robuxAmount)}</span>
		<span class="lp-tile-price">{formatMnt(checkout.priceFor(pkg))}</span>
		{#if checkout.bonusFor(pkg) > 0}
			<span class="lp-tile-bonus">+{formatNumber(checkout.bonusFor(pkg))}</span>
		{/if}
		{#if pkg.id === checkout.bestValueId}<span class="lp-tile-flag">Ашигтай</span>{/if}
	</button>
{/snippet}

{#if checkout.catalogue === 'loading'}
	<div class="lp-tiles" aria-busy="true">
		{#each { length: 10 } as _}<div class="lp-tile is-skeleton"></div>{/each}
	</div>
{:else if checkout.catalogue === 'error'}
	<p class="lp-state">
		<img class="lp-state-art" src={ART.alert} alt="" width="1086" height="1448" />
		Үнэ ачаалагдсангүй. <button type="button" class="lp-link" onclick={() => checkout.loadCatalogue()}>Дахин оролдох</button>
	</p>
{:else if !checkout.packages.length}
	<p class="lp-state">Одоогоор худалдаанд гарсан багц алга.</p>
{:else}
	<div class="lp-tiles" role="group" aria-label="Robux-ийн хэмжээ">
		{#each checkout.mainPackages as pkg (pkg.id)}{@render tile(pkg)}{/each}
	</div>

	{#if checkout.bigPackages.length}
		{#if more}
			<div class="lp-tiles is-big" role="group" aria-label="Их хэмжээний багц">
				{#each checkout.bigPackages as pkg (pkg.id)}{@render tile(pkg)}{/each}
			</div>
		{:else}
			<button type="button" class="lp-more" onclick={() => (more = true)}>
				+ Илүү их Robux ({checkout.bigPackages.map((pkg) => formatNumber(pkg.robuxAmount)).join(', ')})
			</button>
		{/if}
	{/if}
{/if}
