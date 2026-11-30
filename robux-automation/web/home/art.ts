// Which avatar art shows where on the landing page. All files live in
// public/img/avatars/ (1086×1448, 3:4, transparent background). To swap art,
// drop the file in and change the path here; nothing else needs to move.
//
// Colour carries meaning: blue is the brand and "in progress", green is
// done, orange is a bonus or a call to act, red is a problem.
export const ART = {
  /** Art panel: the big tilting figure, the second figure, the round sticker. */
  lead: '/img/avatars/bunny.webp',
  second: '/img/avatars/painter.webp',
  sticker: '/img/avatars/wizard.webp',

  /** Order card, by state. */
  waiting: '/img/avatars/captain.webp',
  success: '/img/avatars/success-cheer.webp',
  pending: '/img/avatars/success-thumbs.webp',
  error: '/img/avatars/stop-red.webp',

  /** A check or load that failed and can be retried. */
  alert: '/img/avatars/alert-red.webp',

  /** Bonus-event ribbon, and the "join our group" prompt. */
  bonus: '/img/avatars/bonus-megaphone.webp',
  announce: '/img/avatars/announce-orange.webp'
} as const;
