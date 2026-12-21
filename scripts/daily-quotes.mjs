export const DAILY_QUOTE_TIME_ZONE = 'America/Chicago';

const WALDEN_SOURCE = 'https://www.gutenberg.org/files/205/205-h/205-h.htm';
const EMERSON_SOURCE = 'https://www.gutenberg.org/files/16643/16643-h/16643-h.htm';
const FRANKLIN_SOURCE = 'https://www.gutenberg.org/files/148/148-h/148-h.htm';
const LINCOLN_SOURCE = 'https://www.gutenberg.org/files/3253/3253-h/3253-h.htm';
const MISC_SOURCE = 'https://www.youtube.com/mindofmagick';

// Classic entries are from pre-1929 public-domain works; creator quote links use their supplied source URLs.
/* The immutable starter rotation is used when no shared list is available. Runtime edits are normalized separately before persistence. */
export const DAILY_QUOTES = Object.freeze([
  Object.freeze({ text: 'I went to the woods because I wished to live deliberately.', author: 'Henry David Thoreau', work: 'Walden', source: WALDEN_SOURCE }),
  Object.freeze({ text: 'I know of no more encouraging fact than the unquestionable ability of man to elevate his life by a conscious endeavor.', author: 'Henry David Thoreau', work: 'Walden', source: WALDEN_SOURCE }),
  Object.freeze({ text: 'To affect the quality of the day, that is the highest of arts.', author: 'Henry David Thoreau', work: 'Walden', source: WALDEN_SOURCE }),
  Object.freeze({ text: 'Simplicity, simplicity, simplicity!', author: 'Henry David Thoreau', work: 'Walden', source: WALDEN_SOURCE }),
  Object.freeze({ text: 'Our life is frittered away by detail.', author: 'Henry David Thoreau', work: 'Walden', source: WALDEN_SOURCE }),
  Object.freeze({ text: 'The cost of a thing is the amount of what I will call life which is required to be exchanged for it, immediately or in the long run.', author: 'Henry David Thoreau', work: 'Walden', source: WALDEN_SOURCE }),
  Object.freeze({ text: 'Life is our dictionary.', author: 'Ralph Waldo Emerson', work: 'Essays: First Series', source: EMERSON_SOURCE }),
  Object.freeze({ text: 'Character is higher than intellect.', author: 'Ralph Waldo Emerson', work: 'Essays: First Series', source: EMERSON_SOURCE }),
  Object.freeze({ text: 'Time shall teach him that the scholar loses no hour which the man lives.', author: 'Ralph Waldo Emerson', work: 'Essays: First Series', source: EMERSON_SOURCE }),
  Object.freeze({ text: 'The day is always his who works in it with serenity and great aims.', author: 'Ralph Waldo Emerson', work: 'Essays: First Series', source: EMERSON_SOURCE }),
  Object.freeze({ text: 'Do your work, and I shall know you.', author: 'Ralph Waldo Emerson', work: 'Essays: First Series', source: EMERSON_SOURCE }),
  Object.freeze({ text: 'Do your work, and you shall reinforce yourself.', author: 'Ralph Waldo Emerson', work: 'Essays: First Series', source: EMERSON_SOURCE }),
  Object.freeze({ text: 'What I must do is all that concerns me, not what the people think.', author: 'Ralph Waldo Emerson', work: 'Essays: First Series', source: EMERSON_SOURCE }),
  Object.freeze({ text: 'The great man is he who in the midst of the crowd keeps with perfect sweetness the independence of solitude.', author: 'Ralph Waldo Emerson', work: 'Essays: First Series', source: EMERSON_SOURCE }),
  Object.freeze({ text: 'The present little sacrifice of your vanity will afterwards be amply repaid.', author: 'Benjamin Franklin', work: 'The Autobiography of Benjamin Franklin', source: FRANKLIN_SOURCE }),
  Object.freeze({ text: 'Let us have faith that right makes might, and in that faith let us to the end dare to do our duty as we understand it.', author: 'Abraham Lincoln', work: 'Cooper Union Address', source: LINCOLN_SOURCE }),
  Object.freeze({ text: 'Drugs are fun. Especially when you are high.', author: 'Turpin Tine', work: 'Unemployed', source: MISC_SOURCE }),
  Object.freeze({ text: 'Medazalam. That sounds fun.', author: 'Doug Funny', work: 'Unemployed', source: MISC_SOURCE }),
  Object.freeze({ text: 'Drugs are fun. Especially when you are high.', author: 'Turpin Tine', work: 'Unemployed', source: MISC_SOURCE }),
  Object.freeze({ text: 'Drugs are fun. Especially when you are high.', author: 'Turpin Tine', work: 'Unemployed', source: MISC_SOURCE }),
  Object.freeze({ text: 'Drugs are fun. Especially when you are high.', author: 'Turpin Tine', work: 'Unemployed', source: MISC_SOURCE })
  
]);

/* Validates and canonicalizes quote records for storage: required text is trimmed, HTTPS sources are enforced, IDs receive stable fallbacks, and duplicates are rejected. */
export function normalizeDailyQuotes(quotes) {
  if (!Array.isArray(quotes) || quotes.length === 0) {
    throw new Error('At least one daily quote must remain.');
  }

  const normalized = quotes.map((quote, index) => {
    if (!quote || typeof quote !== 'object' || Array.isArray(quote)) {
      throw new Error(`Quote ${index + 1} is not a valid record.`);
    }

    const requiredText = (value, field) => {
      const text = String(value ?? '').trim();
      if (!text) throw new Error(`${field} is required.`);
      return text;
    };
    const id = String(quote.id ?? '').trim() || `starter-${String(index + 1).padStart(3, '0')}`;
    const text = requiredText(quote.text, 'Quote text');
    const author = requiredText(quote.author, 'Author');
    const work = requiredText(quote.work, 'Work or source title');
    const source = requiredText(quote.source, 'Source URL');
    let sourceUrl;
    try {
      sourceUrl = new URL(source);
    } catch {
      throw new Error('Enter a valid HTTPS source URL.');
    }
    if (sourceUrl.protocol !== 'https:') throw new Error('Source URLs must use HTTPS.');
    return { id, text, author, work, source };
  });

  if (new Set(normalized.map(quote => quote.id)).size !== normalized.length) {
    throw new Error('Daily quote IDs must be unique.');
  }
  return normalized;
}

/* Converts a valid Date into an ISO-like calendar key in the configured local zone, avoiding UTC-midnight errors around the user's day. */
export function dateKeyInTimeZone(date, timeZone = DAILY_QUOTE_TIME_ZONE) {
  if (!(date instanceof Date) || Number.isNaN(date.getTime())) {
    throw new TypeError('A valid Date is required to select the daily quote.');
  }

  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit'
  }).formatToParts(date);
  const part = type => parts.find(item => item.type === type)?.value;
  return `${part('year')}-${part('month')}-${part('day')}`;
}

/* Produces a deterministic unsigned day hash; selectDailyQuote uses it to vary choices without storing per-day state. */
function hashCalendarDay(dayNumber) {
  let hash = dayNumber | 0;
  hash ^= hash >>> 16;
  hash = Math.imul(hash, 0x7feb352d);
  hash ^= hash >>> 15;
  hash = Math.imul(hash, 0x846ca68b);
  hash ^= hash >>> 16;
  return hash >>> 0;
}

/* Selects a deterministic quote for a calendar day. Adjacent days use disjoint even/odd index groups, guaranteeing a different quote when at least two entries exist. */
export function selectDailyQuote(date = new Date(), quotes = DAILY_QUOTES, timeZone = DAILY_QUOTE_TIME_ZONE) {
  if (!Array.isArray(quotes) || quotes.length === 0) {
    throw new TypeError('At least one quote is required.');
  }

  const [year, month, day] = dateKeyInTimeZone(date, timeZone).split('-').map(Number);
  const calendarDay = Math.floor(Date.UTC(year, month - 1, day) / 86_400_000);
  if (quotes.length === 1) return quotes[0];

  // Alternate disjoint index groups by date parity to guarantee adjacent days differ.
  const parity = ((calendarDay % 2) + 2) % 2;
  const eligibleIndexes = quotes.map((_, index) => index).filter(index => index % 2 === parity);
  const selectedIndex = eligibleIndexes[hashCalendarDay(calendarDay) % eligibleIndexes.length];
  return quotes[selectedIndex];
}
