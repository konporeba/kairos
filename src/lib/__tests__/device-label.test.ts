import { deviceLabel, isAppleMobile } from '@/lib/device-label';

const IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.5 Mobile/15E148 Safari/604.1';
const MAC_SAFARI = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.5 Safari/605.1.15';
const MAC_CHROME = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36';
const WIN_EDGE = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36 Edg/140.0.0.0';
const LINUX_FF = 'Mozilla/5.0 (X11; Linux x86_64; rv:140.0) Gecko/20100101 Firefox/140.0';

describe('deviceLabel', () => {
  it('names phones, iPads (which report a Mac) and desktop browsers', () => {
    expect(deviceLabel(IPHONE)).toBe('iPhone');
    expect(deviceLabel(MAC_SAFARI, 5)).toBe('iPad');
    expect(deviceLabel(MAC_SAFARI)).toBe('Mac · Safari');
    expect(deviceLabel(MAC_CHROME)).toBe('Mac · Chrome');
    expect(deviceLabel(WIN_EDGE)).toBe('Windows · Edge');
    expect(deviceLabel(LINUX_FF)).toBe('Linux · Firefox');
    expect(deviceLabel('curl/8')).toBe('Browser');
  });

  it('isAppleMobile: iPhone and iPad only', () => {
    expect(isAppleMobile(IPHONE)).toBe(true);
    expect(isAppleMobile(MAC_SAFARI, 5)).toBe(true);
    expect(isAppleMobile(MAC_SAFARI, 0)).toBe(false);
  });
});
