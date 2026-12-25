import { useWindowDimensions } from 'react-native';

import { CalendarView } from '@/components/calendar-view';
import { TaskScreen } from '@/components/task-screen';
import { WideBreakpoint } from '@/constants/theme';
import { useNow } from '@/hooks/use-now';

/**
 * The Calendar tab (S-08, FR-020), like TickTick's: the window's full width and height, tasks as
 * time blocks around meetings, a day, 3 days or a week. The AI plans sit in its toolbar: "Day
 * plan" opens today's plan to approve or adjust (S-05), "Plan 7 days" the week plan (S-09).
 * On a wide window tasks are added on the grid itself (drag or click, or +); a phone keeps the
 * capture bar too.
 */
export default function CalendarScreen() {
  const now = useNow();
  const wide = useWindowDimensions().width >= WideBreakpoint;
  return (
    <TaskScreen wide fill capture={wide ? 'none' : 'bottom'} header={null}>
      <CalendarView now={now} />
    </TaskScreen>
  );
}
