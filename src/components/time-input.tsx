import { ThemedTextInput, type ThemedTextInputProps } from '@/components/themed-text-input';
import { typedTime } from '@/lib/settings';

/**
 * A 24-hour time box. It opens the number keypad, which has no colon on iPhone, so the owner can
 * type "0930" or "930"; leaving the box shows it as "09:30". Text that is not a time is left as
 * typed, so the form can say what is wrong.
 */
export function TimeInput({ value, onChangeText, onBlur, ...rest }: ThemedTextInputProps) {
  return (
    <ThemedTextInput
      inputMode="numeric"
      maxLength={5}
      value={value}
      onChangeText={onChangeText}
      onBlur={(event) => {
        const time = typedTime(value);
        if (time && time !== value) onChangeText?.(time);
        onBlur?.(event);
      }}
      {...rest}
    />
  );
}
