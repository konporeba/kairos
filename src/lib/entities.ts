// The kinds of data that sync, in the order the engine fetches them.
import { type AiChange, aiChangeEntity } from '@/lib/ai-changes';
import { attachmentEntity, type TaskAttachment } from '@/lib/attachments';
import { type DayPlan, dayPlanEntity } from '@/lib/day-plans';
import { type Habit, type HabitCheckin, habitCheckinEntity, habitEntity } from '@/lib/habits';
import { type Folder, folderEntity, type List, listEntity } from '@/lib/lists';
import { type MeetingNote, meetingNoteEntity } from '@/lib/meeting-notes';
import { type Meeting, meetingEntity } from '@/lib/meetings';
import { type PlanDay, planDayEntity } from '@/lib/plan-days';
import { type Postponement, postponementEntity } from '@/lib/postponements';
import { type Goal, goalEntity, type Project, projectEntity } from '@/lib/projects';
import { type ReadyByShare, readyByShareEntity } from '@/lib/ready-by';
import { type ReportTakeaway, reportTakeawayEntity } from '@/lib/report-takeaways';
import { type Settings, settingEntity } from '@/lib/settings';
import type { EntityDef, EntityName } from '@/lib/sync-model';
import { type Tag, tagEntity } from '@/lib/tags';
import { type Task, taskEntity } from '@/lib/tasks';
import { type TimeEntry, timeEntryEntity } from '@/lib/time-entries';
import { type WeekPlan, weekPlanEntity } from '@/lib/week-plans';
import { type WeeklyReview, weeklyReviewEntity } from '@/lib/weekly-reviews';

/** Rows per entity, as stored on the device. */
export type EntityRows = {
  folder: Folder[];
  list: List[];
  tag: Tag[];
  goal: Goal[];
  project: Project[];
  task: Task[];
  ai_change: AiChange[];
  setting: Settings[];
  meeting: Meeting[];
  day_plan: DayPlan[];
  postponement: Postponement[];
  week_plan: WeekPlan[];
  meeting_note: MeetingNote[];
  time_entry: TimeEntry[];
  plan_day: PlanDay[];
  ready_by_share: ReadyByShare[];
  report_takeaway: ReportTakeaway[];
  weekly_review: WeeklyReview[];
  task_attachment: TaskAttachment[];
  habit: Habit[];
  habit_checkin: HabitCheckin[];
};

export const ENTITIES: { [E in EntityName]: EntityDef<EntityRows[E][number]> } = {
  folder: folderEntity,
  list: listEntity,
  tag: tagEntity,
  goal: goalEntity,
  project: projectEntity,
  task: taskEntity,
  ai_change: aiChangeEntity,
  setting: settingEntity,
  meeting: meetingEntity,
  day_plan: dayPlanEntity,
  postponement: postponementEntity,
  week_plan: weekPlanEntity,
  meeting_note: meetingNoteEntity,
  time_entry: timeEntryEntity,
  plan_day: planDayEntity,
  ready_by_share: readyByShareEntity,
  report_takeaway: reportTakeawayEntity,
  weekly_review: weeklyReviewEntity,
  task_attachment: attachmentEntity,
  habit: habitEntity,
  habit_checkin: habitCheckinEntity,
};

export const ENTITY_NAMES = Object.keys(ENTITIES) as EntityName[];

export function emptyRows(): EntityRows {
  return { folder: [], list: [], tag: [], goal: [], project: [], task: [], ai_change: [], setting: [], meeting: [], day_plan: [], postponement: [], week_plan: [], meeting_note: [], time_entry: [], plan_day: [], ready_by_share: [], report_takeaway: [], weekly_review: [], task_attachment: [], habit: [], habit_checkin: [] };
}
