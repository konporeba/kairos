import { Redirect } from 'expo-router';

/** An old link to Waiting for (S-11): it is a smart list in the Tasks tab now, grouped by person. */
export default function WaitingRedirect() {
  return <Redirect href={{ pathname: '/', params: { list: 'waiting' } }} />;
}
