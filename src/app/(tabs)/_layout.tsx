import { Tabs } from 'expo-router/js-tabs';
import { useWindowDimensions } from 'react-native';

import { AppTabBar } from '@/components/app-tab-bar';
import { WideBreakpoint } from '@/constants/theme';
import { useTheme } from '@/hooks/use-theme';

/**
 * The app's places, like TickTick's: Tasks, Calendar, Matrix and Habits as tabs, and every
 * other place (the AI day plan, Projects, Meeting notes, Weekly review, Reports, AI activity,
 * Settings, the chat, a folder's page) inside the same navigator, so the icon rail (wide window) or tab bar (phone) stays
 * in view on them. AppTabBar draws which ones show where. Going back returns to the place
 * visited before. JavaScript tabs: supported on web, where the Home Screen app runs.
 */
export default function TabsLayout() {
  const theme = useTheme();
  const { width } = useWindowDimensions();
  const wide = width >= WideBreakpoint;
  return (
    <Tabs
      tabBar={(props) => <AppTabBar {...props} />}
      backBehavior="history"
      screenOptions={{
        headerShown: false,
        tabBarHideOnKeyboard: true,
        tabBarPosition: wide ? 'left' : 'bottom',
        animation: 'fade',
        sceneStyle: { backgroundColor: theme.background },
      }}>
      <Tabs.Screen name="index" options={{ title: 'Tasks' }} />
      <Tabs.Screen name="plan" options={{ title: 'Plan', href: null }} />
      <Tabs.Screen name="calendar" options={{ title: 'Calendar' }} />
      <Tabs.Screen name="matrix" options={{ title: 'Matrix' }} />
      <Tabs.Screen name="projects" options={{ title: 'Projects', href: null }} />
      <Tabs.Screen name="habits" options={{ title: 'Habits' }} />
      <Tabs.Screen name="meeting-notes" options={{ title: 'Meetings', href: null }} />
      <Tabs.Screen name="weekly-review" options={{ title: 'Review', href: null }} />
      <Tabs.Screen name="reports" options={{ title: 'Reports', href: null }} />
      <Tabs.Screen name="ai-activity" options={{ title: 'AI activity', href: null }} />
      <Tabs.Screen name="week-plan" options={{ title: 'Week plan', href: null }} />
      <Tabs.Screen name="goals" options={{ title: 'Goal', href: null }} />
      <Tabs.Screen name="account" options={{ title: 'Settings', href: null }} />
      <Tabs.Screen name="chat" options={{ title: 'Ask Kairos', href: null }} />
      <Tabs.Screen name="folders" options={{ title: 'Folder', href: null }} />
    </Tabs>
  );
}
