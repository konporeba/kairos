import { Tabs } from 'expo-router';
import { type ColorValue, StyleSheet, Text } from 'react-native';

import { useTheme } from '@/hooks/use-theme';

function TabGlyph({ glyph, color }: { glyph: string; color: ColorValue }) {
  return (
    <Text accessible={false} style={[styles.glyph, { color }]}>
      {glyph}
    </Text>
  );
}

/** Today, List and Views. JavaScript tabs: supported on web, where the Home Screen app runs. */
export default function TabsLayout() {
  const theme = useTheme();
  return (
    <Tabs
      screenOptions={{
        headerShown: false,
        tabBarHideOnKeyboard: true,
        tabBarActiveTintColor: theme.accent,
        tabBarInactiveTintColor: theme.textSecondary,
        tabBarStyle: { backgroundColor: theme.background, borderTopColor: theme.backgroundSelected },
      }}>
      <Tabs.Screen
        name="index"
        options={{ title: 'Today', tabBarIcon: ({ color }) => <TabGlyph glyph="◉" color={color} /> }}
      />
      <Tabs.Screen
        name="list"
        options={{ title: 'List', tabBarIcon: ({ color }) => <TabGlyph glyph="☰" color={color} /> }}
      />
      <Tabs.Screen
        name="views"
        options={{ title: 'Views', tabBarIcon: ({ color }) => <TabGlyph glyph="▦" color={color} /> }}
      />
    </Tabs>
  );
}

const styles = StyleSheet.create({
  glyph: {
    fontSize: 18,
    lineHeight: 22,
  },
});
