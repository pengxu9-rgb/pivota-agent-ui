/** The development controls contain no credentials. The route enforces its own server gate. */
export function showAgenPazTrial() {
  return process.env.NODE_ENV === 'development' && process.env.NEXT_PUBLIC_AGENPAZ_TRIAL === '1';
}

export const trialPath = '/ops/agenpaz';
export const sampleLink = 'https://store.example/products/new-shade?variant=89001234567890';
