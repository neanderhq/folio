export const STAGES = ['Lead', 'Qualified', 'Discovery', 'Proposal', 'Negotiation', 'Won', 'Lost'] as const;
export const CURRENCIES = ['USD', 'EUR', 'GBP', 'INR'] as const;
// Keep collections small enough to load in full for the workspace UI.
export const CRM_COLLECTION_LIMIT = 500;
