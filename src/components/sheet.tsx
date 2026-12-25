import { type ReactNode, useState } from 'react';
import { Modal, Platform, Pressable, ScrollView, StyleSheet, useWindowDimensions, View, type ViewStyle } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { IconButton } from '@/components/button';
import { Icon, type IconName } from '@/components/icon';
import { ThemedText } from '@/components/themed-text';
import { Radius, Spacing, WideBreakpoint } from '@/constants/theme';
import { useShadows, useTheme } from '@/hooks/use-theme';
import { lastPointer, popoverPosition } from '@/lib/pointer';
import { webOnly } from '@/lib/web-style';

/**
 * A panel over the screen: a bottom sheet on a phone, a centred dialog on a wide window, or a
 * drawer from the left (`side="left"`, the list navigation). With `anchored`, a wide window
 * shows it as a popover beside the click that opened it (TickTick's), without dimming the
 * page. Tapping outside closes it.
 */
export function Sheet({
  visible,
  onClose,
  title,
  children,
  footer,
  side = 'bottom',
  scroll = true,
  anchored = false,
  width,
}: {
  visible: boolean;
  onClose: () => void;
  title?: string;
  children: ReactNode;
  /** Pinned under the content (e.g. Done). */
  footer?: ReactNode;
  side?: 'bottom' | 'left';
  /** False when the content scrolls itself. */
  scroll?: boolean;
  /** On a wide window, open beside the click that opened it. */
  anchored?: boolean;
  /** The dialog's or popover's width on a wide window (default 460, popovers 340). */
  width?: number;
}) {
  const theme = useTheme();
  const shadows = useShadows();
  const insets = useSafeAreaInsets();
  const win = useWindowDimensions();
  const wide = win.width >= WideBreakpoint;
  const drawer = side === 'left';
  // Where the click was when it opened: kept while it stays open.
  const [at, setAt] = useState<{ x: number; y: number } | null>(null);
  const [size, setSize] = useState<{ width: number; height: number } | null>(null);
  const [shown, setShown] = useState(false);
  if (visible !== shown) {
    setShown(visible);
    setAt(visible && anchored && Platform.OS === 'web' ? lastPointer() : null);
    setSize(null);
  }
  const popover = !drawer && wide && anchored && at !== null;
  const dialog = !drawer && wide && !popover;
  const popWidth = width ?? 340;
  const place = popover && at ? popoverPosition(at, { width: popWidth, height: size?.height ?? 0 }, win) : null;
  const body = scroll ? (
    <ScrollView style={styles.flexShrink} contentContainerStyle={styles.body} keyboardShouldPersistTaps="handled" showsVerticalScrollIndicator={false}>
      {children}
    </ScrollView>
  ) : (
    <View style={[styles.flexShrink, drawer && styles.flex]}>{children}</View>
  );
  return (
    <Modal visible={visible} transparent animationType="fade" onRequestClose={onClose}>
      <View style={[styles.root, drawer ? styles.rootLeft : dialog ? styles.rootCentre : popover ? null : styles.rootBottom]}>
        <Pressable accessibilityLabel="Close" onPress={onClose} style={[StyleSheet.absoluteFill, { backgroundColor: popover ? 'transparent' : theme.scrim }]} />
        <View
          role="dialog"
          aria-modal
          aria-label={title}
          onLayout={popover ? (e) => setSize({ width: e.nativeEvent.layout.width, height: e.nativeEvent.layout.height }) : undefined}
          style={[
            styles.panel,
            { backgroundColor: theme.backgroundElement, borderColor: theme.border, boxShadow: shadows.raised },
            drawer
              ? [styles.drawer, { paddingTop: insets.top + Spacing.two, paddingBottom: insets.bottom }]
              : popover && place
                ? [styles.popover, { width: popWidth, left: place.left, top: place.top, maxHeight: win.height - 16, opacity: size ? 1 : 0 }]
                : dialog
                  ? [styles.dialog, width ? { maxWidth: width } : null]
                  : [styles.bottom, { paddingBottom: Math.max(insets.bottom, Spacing.three) }],
          ]}>
          {!drawer && !dialog && !popover ? <View style={[styles.grabber, { backgroundColor: theme.border }]} /> : null}
          {title ? (
            <View style={styles.head}>
              <ThemedText type="headline" role="heading" aria-level={2} style={styles.flex}>
                {title}
              </ThemedText>
              <IconButton icon="x" size="sm" accessibilityLabel="Close" onPress={onClose} />
            </View>
          ) : null}
          {body}
          {footer ? <View style={styles.footer}>{footer}</View> : null}
        </View>
      </View>
    </Modal>
  );
}

export type MenuItem = {
  key: string;
  label: string;
  icon?: IconName;
  /** The icon's own colour (e.g. a priority flag's), else the row's. */
  iconColour?: string;
  /** A second line, or the current value at the right. */
  hint?: string;
  tone?: 'danger' | 'accent';
  /** A ticked option (radio-like menus such as "Group by"). */
  selected?: boolean;
  disabled?: boolean;
  /** Keep the sheet open after the press (toggles). */
  stay?: boolean;
  onPress: () => void;
};

/** Rows of a menu: icon, label and a hint or a tick. Used in ⋯ menus and pickers. */
export function MenuRows({ items, onDone }: { items: (MenuItem | { key: string; heading: string })[]; onDone?: () => void }) {
  const theme = useTheme();
  return (
    <View role="menu" style={styles.menu}>
      {items.map((item) => {
        if ('heading' in item) {
          return (
            <ThemedText key={item.key} type="kicker" themeColor="textTertiary" style={styles.menuHeading}>
              {item.heading}
            </ThemedText>
          );
        }
        const fg = item.disabled ? theme.textTertiary : item.tone === 'danger' ? theme.danger : item.tone === 'accent' ? theme.accent : theme.text;
        return (
          <Pressable
            key={item.key}
            role="menuitem"
            aria-checked={item.selected}
            aria-disabled={item.disabled}
            disabled={item.disabled}
            accessibilityLabel={item.hint && !item.selected ? `${item.label}, ${item.hint}` : item.label}
            onPress={() => {
              if (!item.stay) onDone?.();
              item.onPress();
            }}
            style={(state) => [
              styles.menuRow,
              (state as { hovered?: boolean }).hovered || state.pressed ? { backgroundColor: theme.backgroundSelected } : null,
              webOnly<ViewStyle>({ cursor: item.disabled ? 'default' : 'pointer' }),
            ]}>
            {item.icon ? <Icon name={item.icon} size={18} color={item.iconColour ?? fg} filled={item.iconColour !== undefined && item.icon === 'flag'} /> : null}
            <View style={styles.flex}>
              <ThemedText style={{ color: fg }}>{item.label}</ThemedText>
              {item.hint ? (
                <ThemedText type="caption" themeColor="textSecondary" numberOfLines={2}>
                  {item.hint}
                </ThemedText>
              ) : null}
            </View>
            {item.selected ? <Icon name="check" size={18} color={theme.accent} /> : null}
          </Pressable>
        );
      })}
    </View>
  );
}

/** A sheet holding only a menu: pressing an item closes it, then runs the item. */
export function MenuSheet({
  visible,
  onClose,
  title,
  items,
}: {
  visible: boolean;
  onClose: () => void;
  title?: string;
  items: (MenuItem | { key: string; heading: string })[];
}) {
  return (
    <Sheet visible={visible} onClose={onClose} title={title} anchored>
      <MenuRows items={items} onDone={onClose} />
    </Sheet>
  );
}

const styles = StyleSheet.create({
  root: {
    flex: 1,
  },
  rootBottom: {
    justifyContent: 'flex-end',
  },
  rootCentre: {
    justifyContent: 'center',
    alignItems: 'center',
    padding: Spacing.four,
  },
  rootLeft: {
    flexDirection: 'row',
  },
  panel: {
    borderWidth: 1,
  },
  bottom: {
    maxHeight: '88%',
    borderTopLeftRadius: Radius.xl,
    borderTopRightRadius: Radius.xl,
    borderBottomWidth: 0,
    paddingTop: Spacing.two,
  },
  popover: {
    position: 'absolute',
    borderRadius: Radius.lg,
    paddingTop: Spacing.two,
    paddingBottom: Spacing.one,
  },
  dialog: {
    width: '100%',
    maxWidth: 460,
    maxHeight: '85%',
    borderRadius: Radius.xl,
    paddingTop: Spacing.two,
    paddingBottom: Spacing.two,
  },
  drawer: {
    width: 300,
    maxWidth: '86%',
    height: '100%',
    borderTopRightRadius: Radius.xl,
    borderBottomRightRadius: Radius.xl,
    borderLeftWidth: 0,
  },
  grabber: {
    alignSelf: 'center',
    width: 40,
    height: 4,
    borderRadius: 2,
    marginBottom: Spacing.two,
  },
  head: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.two,
    paddingHorizontal: Spacing.three + Spacing.one,
    paddingBottom: Spacing.two,
  },
  body: {
    gap: Spacing.three,
    paddingHorizontal: Spacing.three + Spacing.one,
    paddingBottom: Spacing.three,
  },
  footer: {
    paddingHorizontal: Spacing.three + Spacing.one,
    paddingTop: Spacing.two,
  },
  flex: {
    flex: 1,
  },
  flexShrink: {
    flexShrink: 1,
  },
  menu: {
    marginHorizontal: -Spacing.two,
  },
  menuHeading: {
    paddingHorizontal: Spacing.two + 2,
    paddingTop: Spacing.three,
    paddingBottom: Spacing.one,
  },
  menuRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.three - 2,
    minHeight: 48,
    paddingHorizontal: Spacing.two + 2,
    paddingVertical: Spacing.two,
    borderRadius: Radius.md,
  },
});
