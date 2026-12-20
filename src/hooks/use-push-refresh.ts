import { useEffect } from 'react';
import { AppState } from 'react-native';

import { refreshPushSubscription } from '@/lib/push';

/**
 * Re-saves this device's push subscription when the signed-in app opens and each time it
 * returns to the foreground (S-10): iOS can drop subscriptions, and the server forgets
 * devices the push service reports as gone. Does nothing where push is off or unsupported.
 */
export function usePushRefresh() {
  useEffect(() => {
    void refreshPushSubscription();
    const sub = AppState.addEventListener('change', (state) => {
      if (state === 'active') void refreshPushSubscription();
    });
    return () => sub.remove();
  }, []);
}
