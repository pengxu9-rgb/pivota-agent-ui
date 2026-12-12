import { hasShoppingLink } from './productLink';
import { hasSensitiveShoppingText } from './sensitiveShoppingText';
import type { ProductResponse } from '@/lib/api';

export { hasSensitiveShoppingText };

export type ShoppingBrief = {
  intent: string;
  category?: string;
  namedProduct?: boolean;
  requestedSize?: string;
  fragranceFree?: boolean;
  budget?: { amount: number; currency: string; exclusive: boolean };
  requestedCount?: number;
};
export type RequestIdentity = { conversationId: string; requestId: string; ownerEpoch: string };
export type EvidenceSource = { label: string; url: string; observedAt?: string; stale?: boolean };
export type FragranceVerification = { productId: string; merchantId: string; sourceUrl: string; observedAt: string; expiresAt: string; claim: string; ingredients: string; complete: true; available: true };
export type DecisionProduct = {
  verification?: FragranceVerification;
  product: ProductResponse;
  eligibility?: 'candidate' | 'rejected' | 'unverified';
  fragrance: 'conflict' | 'verified' | 'unverified';
  ingredientEvidence: string;
  sources: EvidenceSource[];
  size: string;
  price: string;
  retailer: string;
  variantId?: string;
  alternatives: string[];
  tradeoffs: string[];
  missing: string[];
};
export type DecisionReport = { summary: string; items: DecisionProduct[]; compared: boolean; fragranceRequired?: boolean; includeIngredients?: boolean };
export type ShoppingTask = {
  brief: ShoppingBrief;
  displayedProducts: ProductResponse[];
  savedProducts: ProductResponse[];
  request?: { id: string; status: 'pending' | 'complete' | 'error' | 'interrupted'; query: string };
  draft: string;
};
export const newShoppingTask = (): ShoppingTask => ({ brief: { intent: '' }, displayedProducts: [], savedProducts: [], draft: '' });

const categoryPattern = /\b(moisturi[sz]ers?|cleansers?|serums?|sunscreens?|shampoos?|conditioners?|lipsticks?|foundations?|blush|dresses?|jackets?|jeans|sneakers?|shoes|headphones|earbuds|laptops?|phones?)\b/i;
const budgetPattern = /\b(under|below|less than|up to|at most|budget(?: of)?|maximum(?: of)?)\s*(?:(USD|EUR|GBP|CAD|AUD)\s*|([$€£])\s*)?(\d+(?:\.\d{1,2})?)\s*(USD|EUR|GBP|CAD|AUD|dollars?|euros?|pounds?)?\b/i;
const fragrancePattern = /\b(fragrance[ -]free|without fragrance|no fragrance)\b/i;
const countPattern = /\b(?:show|find|suggest|recommend|compare)(?:\s+(?:me|the|only|first|best))*\s+([1-9]\d?|one|two|three|four|five)(?=\s|$)|\b(\d+|one|two|three|four|five)\s+(?:(?:good|best|suitable)\s+)?(?:options|products|alternatives)\b/i;
const numberWords: Record<string, number> = { one: 1, two: 2, three: 3, four: 4, five: 5 };

// A product goal and its constraints have separate lifecycles. Asking for more
// candidates is discovery, but is not by itself permission to discard requirements.
const discoveryPrefix = /^(?:(?:please|actually|instead|now|then)\s+)*(?:(?:can|could|would)\s+you\s+)?(?:find|show|suggest|recommend|search(?:\s+for)?|look\s+for|do\s+you\s+(?:have|carry|sell)|where\s+can\s+i\s+(?:find|buy)|i\s+(?:want|need)(?:\s+to\s+buy)?)\b\s*/i;
const resetTaskPattern = /\b(?:start\s+over|start\s+(?:a\s+)?new\s+(?:search|task)|forget\s+(?:the\s+)?(?:previous|old)\s+(?:search|task|requirements|constraints))\b/i;
const removeSizePattern = /\b(?:remove|drop|ignore|clear)\s+(?:the\s+)?size(?:\s+(?:constraint|requirement))?\b|\bany size\b/i;
const removeBudgetPattern = /\b(?:remove|drop|ignore|clear)\s+(?:the\s+)?(?:budget|price limit)\b|\b(?:no|without)\s+(?:a\s+)?(?:budget|price limit)\b/i;
const removeFragrancePattern = /\b(?:remove|drop|ignore|clear)\s+(?:the\s+)?fragrance(?:[ -]free)?\s+(?:requirement|constraint)\b|\b(?:not|don't|don’t|no longer)\s+(?:need|require)\s+fragrance[ -]free|\bfragrance[ -]free\s+(?:is\s+)?(?:not|no longer)\s+(?:required|necessary)\b/i;
const goalCategory = (value: string) => value.match(categoryPattern)?.[1]?.toLowerCase().replace('moisturiser', 'moisturizer');
const categoryKey = (value?: string) => value?.replace(/s$/, '');

// A catalog can know a product without indexing all its sizes. Keep the
// requested option separately so retrieval can use the intact product name.
const sizePattern = /\b(?:(?:size\s+)?\d+(?:\.\d+)?\s*(?:fl(?:uid)?\.?\s*oz|oz|ml|milliliters?|liters?|kg|g|grams?|(?:fluid\s+)?ounces?)|(?:US\s+|UK\s+|EU\s+)?size\s+(?:(?:US|UK|EU)\s+)?(?:\d{1,3}(?:\.\d+)?|XX?S|S|M|L|X{1,3}L|small|medium|large))\b/i;
const exactSizePattern = new RegExp('^' + sizePattern.source + '$', 'i');
export function isRequestedSize(value: string): boolean {
  return typeof value === 'string' && value.length <= 64 && !/\p{C}/u.test(value) && exactSizePattern.test(value);
}

const nonDiscoveryStart = /^(?:what|why|how|where|who|can|could|should|would|do|does|is|are|explain|tell me|help me|diagnose|prescribe|treat|write|draft|email|send|translate|calculate|book|cancel|play|code|check|change|keep|remove|drop|ignore|clear|start over|forget|compare|which|show details|yes|no|thanks?|hello|hi)\b/i;

function productClause(query: string): string {
  // Split on instructions, never on the punctuation in e.l.f., Dr.Jart+,
  // Supergoop! or 1.7 fl oz. A title can be entered without an imperative.
  const clauses = query.trim().split(/(?:[;?\n]|\b(?:compare|which|versus)\b|(?<!\bDr|\bMr|\bSt|\bfl|\b\p{L})\.\s+|!\s+(?=(?:find|show|suggest|recommend|search|look|i|my|please|check|keep|remove|drop|do not|don't|only|email|send)\b))/iu);
  const first = clauses[0].trim();
  const budgetFirst = /^i have (?:a )?budget/i.test(first) &&
    !first.replace(/^i have (?:a )?/i, '').replace(budgetPattern, '').trim();
  const clause = resetTaskPattern.test(first) || budgetFirst ? clauses.find(part => discoveryPrefix.test(part.trim()))?.trim() || '' : first;
  if (!discoveryPrefix.test(clause) && (nonDiscoveryStart.test(clause) || isDecisionQuery(clause))) return '';
  return clause.replace(discoveryPrefix, '').replace(/[.?!]+$/, '').trim();
}

// Detect model numbers, brand punctuation and multiword titles. Category
// discovery (including a generic SPF filter) still permits varied products.
function namedProduct(goal: string): boolean {
  const title = goal.split(/\s+(?:for|with|without|from|like|in)\s+/i)[0].trim();
  const identity = title.replace(/\bspf\s*\d+\+?|\bpa\++/gi, '').trim();
  if (categoryPattern.test(identity)) {
    const specific = identity.replace(categoryPattern, '')
      .replace(/\b(?:vegan|organic|natural|unscented|hypoallergenic|oil[ -]free|cruelty[ -]free|non[ -]comedogenic|mineral|daily|facial|face|body|tinted|waterproof|dry|oily|skin|sensitive|wireless|running|pink|red|blue|black|white)\b/gi, '').trim();
    if (!specific) return false;
    // A single distinctive modifier can be a brand even when typed in
    // lowercase ("sony headphones"). Generic category filters stay broad.
    return !/^(?:cheap|affordable|budget|comfortable|sport|water resistant|over[ -]ear|noise[ -]cancel(?:l)?ing|lightweight|gentle|hydrating|clear|gel|cream|best|good|new|a|the)$/i.test(specific);
  }
  return /^["“].+["”]$/u.test(title)
    || /\b[\p{L}\d-]+\s+(?:pro|max|ultra|plus|mini|lite)$/iu.test(identity)
    || /[a-z][A-Z]|\p{L}[.!+]\p{L}|\p{L}[!+]\s/u.test(identity)
    || (/\d/.test(identity) && /\p{L}/u.test(identity))
    || (identity.match(/(?:^|\s)\p{Lu}\p{L}+/gu)?.length ?? 0) >= 2
    || (identity !== title && identity.split(/\s+/).length >= 3);
}

function parseDiscovery(query: string): { goal?: string; requestedSize?: string } {
  if (hasShoppingLink(query) || hasSensitiveShoppingText(query)) return {};
  const clause = productClause(query);
  if (!clause) return {};
  // Cellular generations in product titles must remain part of the model.
  const size = clause.match(sizePattern)?.[0];
  const requestedSize = size && isRequestedSize(size) && size !== '5G' && size !== '4G' ? size : undefined;
  const name = requestedSize ? clause.replace(sizePattern, '').replace(/\(\s*\)/, '') : clause;
  const goal = name.replace(removeSizePattern, '').replace(removeBudgetPattern, '').replace(removeFragrancePattern, '')
    .replace(budgetPattern, '').replace(fragrancePattern, '')
    .replace(/\b(?:keep|retain|using|with)\s+(?:the\s+)?(?:same\s+)?(?:budget|constraints|requirements|preferences)\b.*$/i, '')
    .replace(/\s+(?:in|for)\s+(?:the\s+)?(?:US|USA|United States)\s*$/i, '')
    .trim().replace(/^(?:me\s+)?(?:(?:a|an|only|best|other|more|another|some|same|one|two|three|four|five|[1-9]\d?)\s+)*/i, '')
    .replace(/\b(?:again|instead|please)\s*$/i, '').replace(/(?:\b(?:and|with|but|for|in(?: a)?)|[,;–—]|\s-)\s*$/i, '').replace(/\s+/g, ' ').trim();
  if (/\b(?:first|second|third|these|those|both|shown|displayed)\b/i.test(goal) && /\b(?:evidence|ingredients?|prices?|sizes?|details|retailers?|reviews?)\b/i.test(goal)) return {};
  if (!goal || /^(?:more|another|other|same|something else|instead|only|make it|keep it)$/i.test(goal) || /^(?:options?|products?|alternatives?|ones?|items?|results?)(?:\s+(?:for|from|like|in|of|to)\b.*)?$/i.test(goal) || /^(?:(?:of\s+)?(?:these|those|them)|my brief|the same|something cheaper|cheaper alternatives?)\b/i.test(goal)) return { requestedSize };
  return { goal, requestedSize };
}

export function discoveryGoal(query: string): string | undefined {
  return parseDiscovery(query).goal;
}

export type ShoppingTransition = { kind: 'replace' | 'continue'; goal?: string; category?: string; requestedSize?: string };
export function shoppingTransition(query: string, previous: ShoppingBrief): ShoppingTransition {
  const { goal, requestedSize } = parseDiscovery(query);
  // Comparison titles are references, not new category declarations.
  const category = goalCategory(goal || (!isDecisionQuery(query) ? query : ''));
  const goalWords = (value: string) => value.toLowerCase().split(/\b(?:for|with|without|from|like|in)\b/)[0].replace(/^(?:a|an|the)\s+/, '').replace(/[^\p{L}\p{N} ]/gu, ' ').split(/\s+/).filter(Boolean).map((word) => word.replace(/s$/, ''));
  const nextWords = goalWords(goal || '');
  const oldWords = goalWords(previous.intent);
  const sameWords = nextWords.join(' ') === oldWords.join(' ');
  const addsModifiers = oldWords.length > 0 && nextWords.slice(-oldWords.length).join(' ') === oldWords.join(' ');
  const explicitlyContinues = /\b(?:more|other|another|same|again)\b/i.test(query);
  const sameHeadContinuation = explicitlyContinues && nextWords.length > 0 && oldWords.length > 0 && nextWords[nextWords.length - 1] === oldWords[oldWords.length - 1];
  const sameGoal = Boolean(goal && (sameWords || addsModifiers || sameHeadContinuation || (category && categoryKey(category) === categoryKey(previous.category))));
  const changedCategory = Boolean(category && previous.category && categoryKey(category) !== categoryKey(previous.category));
  const replace = resetTaskPattern.test(query) || Boolean(goal && !sameGoal) || (!goal && changedCategory);
  return { kind: replace ? 'replace' : 'continue', goal, category, requestedSize };
}

export function unsupportedShoppingRequest(query: string): boolean {
  const text = query.trim();
  if (hasSensitiveShoppingText(text)) return true;
  // Explicit product discovery is supported; a medical explanation or a
  // different kind of task must not silently execute the prior product search.
  const requestedGoal = discoveryGoal(text);
  if (requestedGoal && /^(?:(?:a|an|the)\s+)?(?:diagnosis|cause|reason|treatment(?:\s+plan)?|medical advice|prescription)\b/i.test(requestedGoal) && !categoryPattern.test(requestedGoal)) return true;
  if (requestedGoal) return false;
  if (/^(?:diagnose|prescribe|treat|write|draft|email|send|translate|calculate|book|cancel|play|code)\b/i.test(text)) return true;
  if (/^(?:what|why|how|can|could|should|does|is|explain|tell me)\b/i.test(text)) {
    if (/\b(?:diagnose|prescribe|treat|cure|symptoms?|side effects?|use|apply|take|safe|mix|combine)\b/i.test(text)) return true;
    return !/\b(?:compare|comparison|first|second|third|these|those|both|shown|displayed|which of|this product|that product)\b/i.test(text);
  }
  return false;
}

export function deriveBrief(query: string, previous: ShoppingBrief = { intent: '' }): ShoppingBrief {
  if (hasShoppingLink(query) || hasSensitiveShoppingText(query)) return { intent: '' };
  const transition = shoppingTransition(query, previous);
  const retainAll = /\b(?:keep|retain|same|previous)\s+(?:(?:the|same|previous)\s+)?(?:constraints|requirements|preferences)\b/i.test(query);
  const retainBudget = /\b(?:keep|retain|same|previous)\s+(?:(?:the|same|previous)\s+)?budget\b/i.test(query);
  const retainFragrance = /\b(?:keep|retain)\s+(?:the\s+)?fragrance[ -]free\s+(?:constraint|requirement)\b/i.test(query);
  const base: ShoppingBrief = transition.kind === 'replace'
    ? { intent: '', ...(retainAll || retainFragrance ? { fragranceFree: previous.fragranceFree } : {}), ...(retainAll || retainBudget ? { budget: previous.budget } : {}) }
    : previous;
  const budgetMatch = query.match(budgetPattern);
  let budget = base.budget;
  if (budgetMatch) {
    const currency = (budgetMatch[2] || budgetMatch[5] || ({ '$': 'USD', '€': 'EUR', '£': 'GBP' }[budgetMatch[3]]) || base.budget?.currency || '').toUpperCase().replace(/^DOLLARS?$/, 'USD').replace(/^EUROS?$/, 'EUR').replace(/^POUNDS?$/, 'GBP');
    if (currency && Number(budgetMatch[4]) > 0) budget = { currency, amount: Number(budgetMatch[4]), exclusive: /under|below|less than/i.test(budgetMatch[1]) };
  }
  if (removeBudgetPattern.test(query)) budget = undefined;
  let fragranceFree = base.fragranceFree;
  if (removeFragrancePattern.test(query)) fragranceFree = undefined;
  else if (fragrancePattern.test(query)) fragranceFree = true;
  const countMatch = (transition.requestedSize ? query.replace(sizePattern, '') : query).match(countPattern);
  const countText = countMatch?.[1] || countMatch?.[2];
  const requestedCount = countText ? Math.min(12, numberWords[countText.toLowerCase()] || Number(countText)) : base.requestedCount;
  // Constraint and comparison language never becomes part of the search goal.
  const intent = transition.goal || base.intent || transition.category || '';
  const sameProduct = !transition.goal || intent.toLowerCase() === base.intent.toLowerCase();
  const requestedSize = transition.requestedSize ?? (sameProduct && !removeSizePattern.test(query) ? base.requestedSize : undefined);
  return { ...base, namedProduct: namedProduct(intent), requestedSize, ...(transition.category ? { category: transition.category } : {}), budget, fragranceFree, requestedCount, intent };
}

export function queryForBrief(brief: ShoppingBrief): string {
  return [brief.intent || brief.category || 'products', brief.fragranceFree ? 'fragrance-free required' : '', brief.budget ? `${brief.budget.exclusive ? 'under' : 'up to'} ${brief.budget.currency} ${brief.budget.amount}` : ''].filter(Boolean).join('. ');
}
export function productKey(product: ProductResponse): string {
  return JSON.stringify([product.product_id, product.merchant_id || '', product.variant_id || product.product_ref?.variant_id || '', product.default_offer_id || '', product.currency || '']);
}
export function hasExplicitCategory(query: string): boolean {
  return categoryPattern.test(query);
}
export function isDecisionQuery(query: string): boolean {
  return /\b(compare|comparison|versus|vs\.?|first(?!\s+aid\b)|second|third|trade[ -]?offs?|which|ingredients?|evidence|water resistance|zinc oxide)\b/i.test(query);
}
export function contextualSuggestions(brief: ShoppingBrief, hasProducts: boolean): string[] {
  if (!hasProducts) return brief.category ? ['Find options for my brief', 'Change my budget'] : ['Find a moisturizer under $30', 'Help me compare two products'];
  const beauty = /moisturi|cleanser|serum|sunscreen|shampoo|conditioner|lipstick|foundation|blush/.test(brief.category || '');
  return beauty ? ['Compare the first two', 'Check ingredient evidence', 'Find alternatives'] : ['Compare the first two', 'Compare sizes and prices', 'Find alternatives'];
}
