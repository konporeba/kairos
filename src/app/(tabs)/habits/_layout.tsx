import { Stack } from 'expo-router';

/** Pages under this folder stack inside the tab, so the rail or tab bar stays in view. */
export default function Layout() {
  return <Stack screenOptions={{ headerShown: false }} />;
}
