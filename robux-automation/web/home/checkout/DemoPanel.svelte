<!-- Demo only (localhost / VITE_CHECKOUT_DEMO=1): switch the faked buyer
     between the states the real checks can return, to review each one. -->
<script lang="ts">
	import { checkout } from './store.svelte';
	import { demo, SCENARIOS } from './demo.svelte';

	let open = $state(false);
</script>

<div class="lp-demo">
	<button type="button" class="lp-demo-toggle" aria-expanded={open} onclick={() => (open = !open)}>Демо</button>
	{#if open}
		<div class="lp-demo-panel">
			<p>Нэвтрэлт, группын шалгалт, төлбөр — бүгд хуурамч. Хэрэглэгчийн төлөв:</p>
			{#each SCENARIOS as s}
				<label>
					<input type="radio" name="demo-scenario" checked={demo.scenario === s.id} onchange={() => checkout.setScenario(s.id)} />
					{s.label}
				</label>
			{/each}
		</div>
	{/if}
</div>
