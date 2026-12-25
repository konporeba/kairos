import { clampWidth } from '@/hooks/use-pane-width';

describe('pane width', () => {
  it('keeps a dragged width inside its bounds', () => {
    expect(clampWidth(500.4, 360, 760)).toBe(500);
    expect(clampWidth(200, 360, 760)).toBe(360);
    expect(clampWidth(900, 360, 760)).toBe(760);
  });

  it('lets the minimum win on a window too narrow for it', () => {
    expect(clampWidth(500, 360, 300)).toBe(360);
  });
});
