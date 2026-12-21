/* The passwords of the seeded demo accounts, which the README publishes. A file of their own that imports nothing, so
   that a hosted start can refuse one of them as the operator's administrator password at once, without loading the
   seed (api/hosted/environment.ts); the seed itself takes them from here (api/seed/seed.ts). */
export const DEMO_PASSWORDS = { member: 'Demo-Member-2026!', coach: 'Demo-Coach-2026!', admin: 'Demo-Admin-2026!', owner: 'Demo-Owner-2026!', rohan: 'Demo-Rohan-2026!', avinash: 'Demo-Avinash-2026!' };
