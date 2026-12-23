import { splitLinks } from '@/lib/note-links';

const links = (text: string) => splitLinks(text).filter((p) => p.url).map((p) => p.url);

describe('splitLinks', () => {
  it('splits plain text and links, and joins back to the text unchanged', () => {
    const text = 'Order here: https://shop.example.com/item?id=4 then call.\nAlso http://a.pl';
    const parts = splitLinks(text);
    expect(parts).toEqual([
      { text: 'Order here: ' },
      { text: 'https://shop.example.com/item?id=4', url: 'https://shop.example.com/item?id=4' },
      { text: ' then call.\nAlso ' },
      { text: 'http://a.pl', url: 'http://a.pl' },
    ]);
    expect(parts.map((p) => p.text).join('')).toBe(text);
  });

  it('finds links at the start and end of the text', () => {
    expect(splitLinks('https://a.pl')).toEqual([{ text: 'https://a.pl', url: 'https://a.pl' }]);
    expect(links('https://a.pl and https://b.pl')).toEqual(['https://a.pl', 'https://b.pl']);
  });

  it('leaves trailing punctuation and unopened brackets out of the link', () => {
    expect(links('See https://a.pl/x.')).toEqual(['https://a.pl/x']);
    expect(links('Is it https://a.pl/x?')).toEqual(['https://a.pl/x']);
    expect(links('(see https://a.pl/x).')).toEqual(['https://a.pl/x']);
    expect(links('https://en.wikipedia.org/wiki/Boiler_(water)')).toEqual(['https://en.wikipedia.org/wiki/Boiler_(water)']);
  });

  it('does not make links of e-mail addresses, bare domains or other schemes', () => {
    expect(links('Write to anna@example.com or visit example.com')).toEqual([]);
    expect(links('javascript:alert(1) ftp://a.pl mailto:a@b.pl')).toEqual([]);
    expect(links('https://localhost and https://')).toEqual([]);
  });

  it('returns nothing for empty notes, one run for text without links', () => {
    expect(splitLinks('')).toEqual([]);
    expect(splitLinks('Just text')).toEqual([{ text: 'Just text' }]);
  });
});
