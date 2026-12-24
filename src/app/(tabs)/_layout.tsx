import { Tabs } from 'expo-router/js-tabs';
import { useWindowDimensions } from 'react-native';

import { AppTabBar } from '@/components/app-tab-bar';
import { WideBreakpoint } from '@/constants/theme';
import { useTheme } from '@/hooks/use-theme';

/**
 * Today, Lists and Views, with the custom dock (phone) or sidebar (wide window) from
 * AppTabBar. JavaScript tabs: supported on web, where the Home Screen app runs.
 */
export default function TabsLayout() {
  const theme = useTheme();
  const { width } = useWindowDimensions();
  const wide = width >= WideBreakpoint;
  return (
    <Tabs
      tabBar={(props) => <AppTabBar {...props} />}
      screenOptions={{
        headerShown: false,
        tabBarHideOnKeyboard: true,
        tabBarPosition: wide ? 'left' : 'bottom',
        animation: 'fade',
        sceneStyle: { backgroundColor: theme.background },
      }}>
      <Tabs.Screen name="index" options={{ title: 'Today' }} />
      <Tabs.Screen name="list" options={{ title: 'Lists' }} />
      <Tabs.Screen name="views" options={{ title: 'Views' }} />
    </Tabs>
  );
}
