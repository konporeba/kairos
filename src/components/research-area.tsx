import { useState } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';

import { Choice, choiceStyles } from '@/components/choice';
import { ThemedText } from '@/components/themed-text';
import { ThemedTextInput } from '@/components/themed-text-input';
import { Spacing } from '@/constants/theme';
import { useTasks } from '@/hooks/use-tasks';
import { useTheme } from '@/hooks/use-theme';
import {
  HOME_AREA_MAX,
  homeAreaOf,
  homeAreaProblem,
  RESEARCH_RADII,
  type ResearchRadius,
  type SettingFields,
} from '@/lib/settings';

const PRIVACY = "Research uses only this text to find places near you. Kairos never reads your device's location.";

/**
 * Where nearby research looks (S-28): the owner's home area as free text and a radius; synced to
 * every device. Blank clears the area, and nearby research then asks for one.
 */
export function ResearchArea() {
  const theme = useTheme();
  const { settings, setHours } = useTasks();
  const [draft, setDraft] = useState<{ area: string; radius: ResearchRadius } | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const summary = settings.homeArea ? `${settings.homeArea}, within ${settings.researchRadiusKm} km` : 'No home area set';

  if (draft === null) {
    return (
      <Pressable
        role="button"
        accessibilityLabel={`Research, ${summary}. Edit`}
        onPress={() => {
          setProblem(null);
          setDraft({ area: settings.homeArea ?? '', radius: settings.researchRadiusKm });
        }}
        style={[styles.box, { backgroundColor: theme.backgroundElement }]}>
        <ThemedText type="smallBold">Research</ThemedText>
        <ThemedText type="small" themeColor="textSecondary">
          {summary}
        </ThemedText>
        <ThemedText type="small" themeColor="textSecondary">
          {PRIVACY}
        </ThemedText>
        <ThemedText type="small" style={{ color: theme.accent }}>
          Edit
        </ThemedText>
      </Pressable>
    );
  }

  async function save() {
    if (!draft) return;
    const tooLong = homeAreaProblem(draft.area);
    if (tooLong) return setProblem(tooLong);
    const area = homeAreaOf(draft.area);
    const fields: SettingFields = {};
    if (area !== settings.homeArea) fields.home_area = area;
    if (draft.radius !== settings.researchRadiusKm) fields.research_radius_km = draft.radius;
    try {
      if (Object.keys(fields).length > 0) await setHours(fields);
      setDraft(null);
    } catch {
      setProblem("Couldn't save on this device. Try again.");
    }
  }

  return (
    <View style={[styles.box, { backgroundColor: theme.backgroundElement }]}>
      <ThemedText type="smallBold">Research</ThemedText>
      <ThemedText type="small" themeColor="textSecondary">
        Your home area: a town or district. Nearby research looks for places within the distance you pick. Leave it blank to clear it.
      </ThemedText>
      <ThemedTextInput
        value={draft.area}
        onChangeText={(area) => setDraft({ ...draft, area })}
        accessibilityLabel="Home area"
        placeholder="Kraków, Podgórze"
        maxLength={HOME_AREA_MAX + 20}
        autoComplete="off"
      />
      <View role="radiogroup" aria-label="Research radius" style={choiceStyles.choices}>
        {RESEARCH_RADII.map((km) => (
          <Choice key={km} label={`${km} km`} selected={draft.radius === km} onPress={() => setDraft({ ...draft, radius: km })} />
        ))}
      </View>
      <ThemedText type="small" themeColor="textSecondary">
        {PRIVACY}
      </ThemedText>
      {problem ? (
        <ThemedText type="small" role="alert" style={{ color: theme.accent }}>
          {problem}
        </ThemedText>
      ) : null}
      <View style={styles.row}>
        <Pressable role="button" onPress={() => void save()}>
          <ThemedText type="smallBold" style={{ color: theme.accent }}>
            Save
          </ThemedText>
        </Pressable>
        <Pressable role="button" onPress={() => setDraft(null)}>
          <ThemedText type="small" themeColor="textSecondary">
            Cancel
          </ThemedText>
        </Pressable>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  box: {
    gap: Spacing.two,
    padding: Spacing.three,
    borderRadius: Spacing.three,
  },
  row: {
    flexDirection: 'row',
    gap: Spacing.four,
  },
});
