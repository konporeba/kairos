import { Redirect, useLocalSearchParams } from 'expo-router';

/**
 * An old link to one list (or "all" / "inbox"): lists open in the Tasks tab now, with their
 * editor and "Sort with AI" in its ⋯ menu.
 */
export default function ListRedirect() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const list = id === 'all' || id === 'inbox' ? id : `list:${id}`;
  return <Redirect href={{ pathname: '/', params: { list } }} />;
}
