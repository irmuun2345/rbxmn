# Landing page — one card, light and blue

## Shape

`/` is a top bar (text wordmark, a few links, the sign-in pill), a bonus-event
ribbon while an event runs, and two panels:

- **Art panel** — original sketch-style blocky avatars on a pastel blue band
  with outline circles and plus marks. The avatars are SVGs in
  `public/img/avatars/`, drawn by `scripts/build-avatars.js`; replace any file
  with real artwork of the same name.
- **Checkout card** — the whole top-up.

No slogans, no "how it works", no FAQ, no delivery explainer on this page;
those can return on their own pages later.

## Checkout flow

1. **Хэдэн Robux?** — 100 to 1,000 in a grid (the range most buyers want);
   larger packages fold under «Илүү их Robux». Prices come from the catalogue.
2. **Цэнэглэх арга** — appears once an amount is picked. The account is checked
   automatically and the three methods are shown with what this buyer can use:

   | Method | Name on the site | Speed | Who |
   | --- | --- | --- | --- |
   | Group payout | Шууд цэнэглэлт | instant once paid | regular customers: 14 days in the group |
   | Robux Send | Шуурхай цэнэглэлт | 5–15 minutes | up to 500 a day, 1,000 a month |
   | Pending Robux | Энгийн цэнэглэлт | 6–7 days (Roblox pending) | everyone |

   What cannot be used is greyed out with the reason. Шууд is picked
   automatically when it is open, else Шуурхай if the amount fits, else
   Энгийн. Buyers not in the group are invited to join (new tab).
3. **Төлөх** — creates the order and opens payment in one tap, then tracks it
   on the same card until the Robux land.

## Demo mode (for design, until the systems are live)

On `localhost`, or in a build made with `VITE_CHECKOUT_DEMO=1`, sign-in, the
group check, Robux Send limits, joining the group and payment are all faked
(`web/home/checkout/demo.svelte.ts`). A «Демо» switch in the corner picks the
buyer: new, joined (9 days left), regular, or nearly out of Robux Send room.
Add `?real` to a localhost URL to use the real endpoints instead. Deployed
builds use the real endpoints.

## Still to decide

- Per-package bonus tiers (poster: 10% at 500 → 20% at 3,000) need a backend
  change; the page shows the one event-wide bonus today.
- The live catalogue must contain the 100–400 packages for the grid to show
  them; packages are added in the admin dashboard.
- ~~`/app` still uses the old method names~~ — done: `/app` is on the light
  theme (`web/app.ts` → `/dist/app.css`) and uses Шууд / Шуурхай / Энгийн.
