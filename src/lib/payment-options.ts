/**
 * WHETHER THE CLIENT MAY PAY BY CARD.
 *
 * Off. The agency's review on 13 October 2026: payment is to be limited to
 * bank accounts. This flipped twice before landing there, which is why the
 * card path is switched off rather than deleted. The Pinch tokenisation, the
 * form and the admin card view all still work, and turning this back on is a
 * one-word change with nothing to rebuild.
 *
 * One switch, read in two places. The payment form hides the card fields,
 * and the server refuses a card even if one is sent to it directly. Hiding a
 * form is not the same as closing the door behind it.
 *
 * Nothing is ever charged either way. Details are captured and passed to
 * accounting; see the interlock in `api/cron/process-payment`.
 */
export const CARD_PAYMENTS_ENABLED: boolean = false;
