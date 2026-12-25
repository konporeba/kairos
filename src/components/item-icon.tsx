import { Icon } from '@/components/icon';
import { TAG_SWATCH } from '@/components/tag-chip';
import { useTheme } from '@/hooks/use-theme';
import { iconFor } from '@/lib/list-icons';

/** A list's or tag's interface icon, in its colour (or the quiet text colour). */
export function ItemIcon({
  item,
  kind,
  size = 16,
  colour,
}: {
  item: { name: string; icon?: string | null; colour?: string | null };
  kind: 'list' | 'tag';
  size?: number;
  /** Overrides the item's colour (e.g. the accent when it is the open list). */
  colour?: string;
}) {
  const theme = useTheme();
  const swatch = item.colour ? TAG_SWATCH[item.colour] : undefined;
  return <Icon name={iconFor(item, kind)} size={size} color={colour ?? swatch ?? theme.textSecondary} strokeWidth={2} />;
}
