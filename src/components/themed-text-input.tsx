import { type ComponentRef, type Ref, useState } from 'react';
import { StyleSheet, TextInput, type TextInputProps, type TextStyle } from 'react-native';

import { Fonts, Radius, Spacing } from '@/constants/theme';
import { useShadows, useTheme } from '@/hooks/use-theme';
import { webOnly } from '@/lib/web-style';

export type ThemedTextInputProps = TextInputProps & {
  ref?: Ref<ComponentRef<typeof TextInput>>;
  /** No box: for inputs that sit inside their own container (the capture composer). */
  bare?: boolean;
};

/** Text input in the Kairos style: soft field, accent ring while focused. */
export function ThemedTextInput({ style, bare = false, onFocus, onBlur, ...rest }: ThemedTextInputProps) {
  const theme = useTheme();
  const shadows = useShadows();
  const [focused, setFocused] = useState(false);
  return (
    <TextInput
      placeholderTextColor={theme.textTertiary}
      selectionColor={theme.accent}
      onFocus={(e) => {
        setFocused(true);
        onFocus?.(e);
      }}
      onBlur={(e) => {
        setFocused(false);
        onBlur?.(e);
      }}
      style={[
        styles.input,
        { color: theme.text },
        bare
          ? styles.bare
          : {
              backgroundColor: theme.backgroundElement,
              borderColor: focused ? theme.accent : theme.border,
              boxShadow: focused ? shadows.focus : undefined,
            },
        style,
      ]}
      {...rest}
    />
  );
}

const styles = StyleSheet.create({
  input: {
    fontFamily: Fonts.sans,
    fontSize: 16,
    paddingHorizontal: Spacing.three,
    paddingVertical: Spacing.two + Spacing.one,
    borderRadius: Radius.md,
    borderWidth: 1,
    ...webOnly<TextStyle>({ outlineStyle: 'none', transitionProperty: 'border-color, box-shadow', transitionDuration: '160ms' }),
  },
  bare: {
    borderWidth: 0,
    backgroundColor: 'transparent',
    paddingHorizontal: 0,
  },
});
