import { requestCapture, subscribeCapture, typingIn } from '@/lib/command-bus';
import { matchesQuery, matchRank, moveActive, shortcutLabel } from '@/lib/command-palette';

describe('matchesQuery', () => {
  it('matches every word anywhere, ignoring case and accents', () => {
    expect(matchesQuery('Weekly review', 'review')).toBe(true);
    expect(matchesQuery('Spotkanie z Łukaszem', 'lukasz spot')).toBe(true);
    expect(matchesQuery('Reports', 'report week')).toBe(false);
  });

  it('matches anything for an empty query', () => {
    expect(matchesQuery('Today', '  ')).toBe(true);
  });
});

describe('matchRank', () => {
  it('ranks a prefix above a word start above a match inside a word', () => {
    expect(matchRank('Reports', 'rep')).toBe(2);
    expect(matchRank('Weekly review', 'rev')).toBe(1);
    expect(matchRank('Preview', 'rev')).toBe(0);
  });
});

describe('moveActive', () => {
  it('wraps at both ends', () => {
    expect(moveActive(2, 3, 1)).toBe(0);
    expect(moveActive(0, 3, -1)).toBe(2);
    expect(moveActive(-1, 3, 1)).toBe(0);
    expect(moveActive(-1, 3, -1)).toBe(2);
  });

  it('has nothing to move to without rows', () => {
    expect(moveActive(0, 0, 1)).toBe(-1);
  });
});

describe('shortcutLabel', () => {
  it('uses the command key on Apple devices', () => {
    expect(shortcutLabel('K', 'MacIntel')).toBe('⌘K');
    expect(shortcutLabel('K', 'iPhone')).toBe('⌘K');
    expect(shortcutLabel('K', 'Win32')).toBe('Ctrl K');
  });
});

describe('capture requests', () => {
  it('goes to the capture bar subscribed last', () => {
    const first = jest.fn();
    const second = jest.fn();
    const offFirst = subscribeCapture(first);
    const offSecond = subscribeCapture(second);
    expect(requestCapture('dentist tomorrow')).toBe(true);
    expect(second).toHaveBeenCalledWith('dentist tomorrow');
    expect(first).not.toHaveBeenCalled();
    offSecond();
    offFirst();
  });

  it('keeps a request made with no capture bar for the next one', () => {
    expect(requestCapture(null)).toBe(false);
    const later = jest.fn();
    const off = subscribeCapture(later);
    expect(later).toHaveBeenCalledWith(null);
    off();
    // Taken once only.
    const another = jest.fn();
    const offAnother = subscribeCapture(another);
    expect(another).not.toHaveBeenCalled();
    offAnother();
  });
});

describe('typingIn', () => {
  it('is true in fields and editable text only', () => {
    expect(typingIn({ tagName: 'INPUT' } as unknown as EventTarget)).toBe(true);
    expect(typingIn({ tagName: 'TEXTAREA' } as unknown as EventTarget)).toBe(true);
    expect(typingIn({ tagName: 'DIV', isContentEditable: true } as unknown as EventTarget)).toBe(true);
    expect(typingIn({ tagName: 'DIV' } as unknown as EventTarget)).toBe(false);
    expect(typingIn(null)).toBe(false);
  });
});
