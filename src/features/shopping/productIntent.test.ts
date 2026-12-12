import { describe, expect, it } from 'vitest';
import { shoppingHistoryText } from './productLink';
import { deriveBrief, discoveryGoal, hasSensitiveShoppingText, isDecisionQuery, isRequestedSize, queryForBrief, unsupportedShoppingRequest } from './model';

describe('Shopping Agent product identity', () => {
  it.each([
    'Supergoop Unseen Sunscreen SPF 50',
    'Supergoop! Unseen Sunscreen SPF 50',
    'supergoop unseen sunscreen spf 50',
    'supergoop unseen sunscreen',
    'Dr.Jart+ Cicapair Tiger Grass Color Correcting Treatment',
    'e.l.f. Power Grip Primer',
    'airpods pro',
    'sony headphones',
    'AirPods Pro 2',
    'Sony WH-1000XM5',
    'New Balance 990v6',
    'First Aid Beauty Ultra Repair Cream',
    'The Ordinary Niacinamide 10% + Zinc 1%',
    'Samsung Galaxy S24 5G',
  ])('keeps the same product name with and without a search verb (%s)', name => {
    for (const prompt of [name, 'Find ' + name, 'Do you carry ' + name + '?']) {
      const brief = deriveBrief(prompt);
      expect(brief).toMatchObject({ intent: name, namedProduct: true });
      expect(queryForBrief(brief)).toBe(name);
      expect(brief.requestedSize).toBeUndefined();
      expect(unsupportedShoppingRequest(prompt)).toBe(false);
      expect(isDecisionQuery(prompt)).toBe(false);
    }
  });

  it('preserves an explicit budget before a product request', () => {
    const ask = 'I have a budget of $40. Find Supergoop Unseen Sunscreen SPF 50';
    expect(deriveBrief(ask)).toMatchObject({intent: 'Supergoop Unseen Sunscreen SPF 50', budget: { amount: 40, currency: 'USD' }});
    expect(hasSensitiveShoppingText('I have an allergy. Find sunscreen')).toBe(true);
    expect(hasSensitiveShoppingText(ask + '. My PIN is 1234')).toBe(true);
  });

  it('keeps the title before a second instruction', () => {
    const name = 'Supergoop! Unseen Sunscreen SPF 50';
    const suffix = ' for the US. Show product details and price only.';
    expect(discoveryGoal(name + suffix)).toBe(name);
    expect(discoveryGoal('Find ' + name + suffix)).toBe(name);
    expect(discoveryGoal('Find AirPods Pro 2. Email me the results.')).toBe('AirPods Pro 2');
    expect(discoveryGoal('Find Dr. Jart+ Cicapair. It is a gift.')).toBe('Dr. Jart+ Cicapair');
  });

  it.each([
    ['Supergoop Unseen Sunscreen SPF 50 1.7 fl oz', 'Supergoop Unseen Sunscreen SPF 50', '1.7 fl oz'],
    ['Find Supergoop! Unseen Sunscreen SPF 50 (1.7 fl oz)', 'Supergoop! Unseen Sunscreen SPF 50', '1.7 fl oz'],
    ['Find 50 mL Supergoop Unseen Sunscreen SPF 50', 'Supergoop Unseen Sunscreen SPF 50', '50 mL'],
    ['Find e.l.f. Power Grip Primer 0.811 fl. oz.', 'e.l.f. Power Grip Primer', '0.811 fl. oz'],
    ['First Aid Beauty Ultra Repair Cream, 120g', 'First Aid Beauty Ultra Repair Cream', '120g'],
    ['Nike Air Max 90 size 10', 'Nike Air Max 90', 'size 10'],
    ['Find Nike Air Max 90 in size 10.5', 'Nike Air Max 90', 'size 10.5'],
    ['Find New Balance 990v6 US size 9', 'New Balance 990v6', 'US size 9'],
  ])('preserves the required option separately for %s', (prompt, intent, requestedSize) => {
    const brief = deriveBrief(prompt);
    expect(brief).toMatchObject({ intent, namedProduct: true, requestedSize });
    expect(isRequestedSize(requestedSize)).toBe(true);
    expect(queryForBrief(brief)).toEqual(intent);
    expect(brief.requestedCount).toBeUndefined();
  });

  it.each(['', ' 1.7 fl oz', '12 oz ship to John', 'size L?', 'size 9\n', 'size\t9', '1'.repeat(64) + 'g'])(
    'declines partially matched or malformed variant hints (%s)', input => {
      expect(isRequestedSize(input)).toBe(false);
    },
  );

  it('carries the selected size through refinements and clears it on a new product', () => {
    const intent = 'Supergoop Unseen Sunscreen SPF 50';
    const first = deriveBrief('Find ' + intent + ' 1.7 fl oz under $39.99');
    expect(queryForBrief(first)).toBe(intent + '. under USD 39.99');
    const more = deriveBrief('Show me more', first);
    expect(more).toMatchObject({ intent, requestedSize: '1.7 fl oz' });
    const updated = deriveBrief('2.5 fl oz instead', more);
    expect(updated).toMatchObject({ intent, requestedSize: '2.5 fl oz', budget: first.budget });
    expect(deriveBrief('Any size', updated).requestedSize).toBeUndefined();
    const next = deriveBrief('Supergoop Play Sunscreen SPF 50', updated);
    expect(next.requestedSize).toBeUndefined();
    expect(next.intent).toBe('Supergoop Play Sunscreen SPF 50');
  });

  it('does not adopt the size from a comparison reference', () => {
    const first = deriveBrief('Find a moisturizer under $30');
    const next = deriveBrief('Compare Alpha Moisturizer 120g versus Beta Moisturizer 50g', first);
    expect(next.requestedSize).toBeUndefined();
    expect(next.intent).toBe(first.intent);
  });

  it.each(['sunscreen SPF 50', 'Find Mineral Sunscreen SPF 50', 'Find two vegan moisturizers', 'Find two moisturizers', 'sunscreen for sensitive skin', 'wireless headphones', 'noise-cancelling headphones'])(
    'keeps ordinary category discovery broad (%s)', query => {
      expect(deriveBrief(query).namedProduct).toBe(false);
    },
  );

  it.each([
    'Find sunscreen for patient Jane Doe', 'Find sunscreen for my daughter Jane Doe who has eczema',
    'Find shampoo. I live at 121 Main Place', 'Find sunscreen for my daughter, DOB 1995 04',
    'Find sunscreen. My PIN is 1234', 'Find body wash. Use 123456 as verification code',
    'Find socks please deliver it to Jenny Doe', 'Find sunscreen for my daughter. Use the code 222333',
    'https%3A%2F%2Fshop.com%2Fproducts%2FABC%3Fvariant%3D321',
    'https%3A%2F%2Fshop%2Ecom%2Fproducts%2FABC%3Fvariant%3D321',
    'https%3A%2F%2Fshop%2Ecom%2Fcheckouts%2Fabc', 'Find socks 12 West Place', 'Find socks 12 West Pkwy',
    'Find shoes 12 West Place Apartment 3', 'Find Nike Air Max 90 in Red, deliver to 123 Any Street',
    'Sunscreen for Steven, member ID F1234', 'find sunscreen and use my stored card',
    'Supergoop Unseen Sunscreen SPF 50. I have lupus.',
    'find shoes for jane at example dot com', 'Find skincare for my psoriasis and eczema',
    'Find sneakers for Mary, 45 Main Ct.', 'Find shoes for a gift. Order ID ABCDE1990',
    'Find sunscreen and my birthdate is 02/28/1995', 'Find shoes 867 5309', 'Contact me at 555-1234',
    'shipping 1234 Oak Court Apt 3', 'Data: janedoe at example dot com',
    'sunscreen user@example.test', 'Find moisturizer for +1 (212) 555-0123',
    'AirPods Pro 2 card 4111 1111 1111 1111', 'Find shoes ４１１１１１１１１１１１１１１１',
    'SPF 50 mail to 123 Main Street', 'My address is 3 Arlington', 'token=private', 'api_key: private', 'Private input hidden',
  ])('does not persist private text as an intent or reuse prior search (%s)', input => {
    expect(hasSensitiveShoppingText(input)).toBe(true);
    expect(shoppingHistoryText(input)).toBe('Private input hidden');
    expect(discoveryGoal(input)).toBeUndefined();
    expect(unsupportedShoppingRequest(input)).toBe(true);
    expect(deriveBrief(input, { intent: 'shoes' })).toEqual({ intent: '' });
  });
});
