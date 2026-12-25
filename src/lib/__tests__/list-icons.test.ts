import { displayName, guessIcon, iconFor, leadingEmoji } from '@/lib/list-icons';

describe('list and tag icons', () => {
  it('shows names without their leading emoji', () => {
    expect(displayName('🎯 WORK TASKS')).toBe('WORK TASKS');
    expect(displayName('⚙️-automation')).toBe('automation');
    expect(displayName('💼WORK MEETINGS')).toBe('WORK MEETINGS');
    expect(displayName('Plain list')).toBe('Plain list');
    expect(displayName('🎉')).toBe('🎉');
  });

  it('reads the leading emoji without variation selectors', () => {
    expect(leadingEmoji('❤️-health')).toBe('❤');
    expect(leadingEmoji('no emoji')).toBeNull();
  });

  it('uses the picked icon, else a guess from the emoji or words, else the default', () => {
    expect(iconFor({ name: '🏠 PERSONAL', icon: 'star' }, 'list')).toBe('star');
    expect(iconFor({ name: '🏠 PERSONAL', icon: null }, 'list')).toBe('home');
    expect(iconFor({ name: '📊-reporting' }, 'tag')).toBe('chart');
    expect(iconFor({ name: 'githubcopilot' }, 'tag')).toBe('code');
    expect(iconFor({ name: 'Errands' }, 'tag')).toBe('hash');
    expect(iconFor({ name: 'Errands' }, 'list')).toBe('list');
    expect(iconFor({ name: 'x', icon: 'notAnIcon' }, 'list')).toBe('list');
    expect(guessIcon('microsoftfabric')).toBe('server');
    expect(guessIcon('dataanalytics')).toBe('chartPie');
  });
});
