import { popoverPosition } from '@/lib/pointer';

const WIN = { width: 1280, height: 800 };

describe('popoverPosition', () => {
  it('opens below and right of the click', () => {
    expect(popoverPosition({ x: 100, y: 100 }, { width: 300, height: 200 }, WIN)).toEqual({ left: 106, top: 106 });
  });
  it('flips left and above near the right and bottom edges', () => {
    expect(popoverPosition({ x: 1200, y: 700 }, { width: 300, height: 200 }, WIN)).toEqual({ left: 894, top: 494 });
  });
  it('stays inside the window when it fits neither way', () => {
    expect(popoverPosition({ x: 600, y: 400 }, { width: 300, height: 790 }, WIN)).toEqual({ left: 606, top: 8 });
  });
});
