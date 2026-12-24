import { Button } from '@/components/button';

type Props = {
  label: string;
  onPress: () => void;
  variant?: 'primary' | 'secondary';
  disabled?: boolean;
};

/** Full-width button used by the sign-in, enrolment and lock screens. */
export function ActionButton({ label, onPress, variant = 'primary', disabled = false }: Props) {
  return <Button label={label} onPress={onPress} variant={variant} size="lg" fullWidth disabled={disabled} />;
}
