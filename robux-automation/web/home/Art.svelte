<!-- The lead avatar in the art panel; tilts with the pointer. -->
<script lang="ts">
	import TiltedCard from '../lib/svelte-bits/TiltedCard.svelte';
	import { ART } from './art';
</script>

<div class="lp-art-stage">
	<TiltedCard
		imageSrc={ART.lead}
		altText=""
		containerHeight="100%"
		containerWidth="100%"
		imageHeight="100%"
		imageWidth="100%"
		radius={0}
		rotateAmplitude={10}
		scaleOnHover={1.03}
		showTooltip={false}
		flipOnClick={false}
		glare={0}
		shadow={0}
		floating
		gyroscope={false}
		class="lp-art-lead"
	/>
</div>
