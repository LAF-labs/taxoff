import { AMEND_ORIGINAL, type Outcome } from './h01-real-dryrun.ts';

export const show = (o: Outcome) => `end=${JSON.stringify(o.end)} steps=${o.steps.join(' ')} journal=${o.journal.join(',')}`;
export const commits = (o: Outcome) => o.actions.filter((a) => /^ATEETBAA002C0[458]$/.test(a));
export const amends = (o: Outcome) => o.fx.state.invoices.filter((i) => i.amendOf === AMEND_ORIGINAL.etan);
