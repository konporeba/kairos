import { router, useLocalSearchParams } from 'expo-router';
import { useState } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';

import { AddTasks } from '@/components/add-tasks';
import { CompleteControl } from '@/components/complete-control';
import { ProjectForm } from '@/components/project-forms';
import { ProjectHealthLine } from '@/components/project-row';
import { TaskRow } from '@/components/task-row';
import { TaskScreen } from '@/components/task-screen';
import { ThemedText } from '@/components/themed-text';
import { ThemedView } from '@/components/themed-view';
import { showUndo } from '@/components/undo-toast';
import { Spacing } from '@/constants/theme';
import { useNow } from '@/hooks/use-now';
import { useProjectHealth } from '@/hooks/use-project-health';
import { useTasks } from '@/hooks/use-tasks';
import { useTheme } from '@/hooks/use-theme';
import { goalOf, type Project, projectTasks } from '@/lib/projects';
import { formatDay, localDay } from '@/lib/tasks';

function goBack() {
  if (router.canGoBack()) router.back();
  else router.replace('/projects' as never);
}

/** Goal, deadline, health, and what can be done with the project. */
function ProjectHeader({ project, openCount, onAdd }: { project: Project; openCount: number; onAdd: () => void }) {
  const theme = useTheme();
  const now = useNow();
  const { goals, completeProject, undoCompleteProject, reopenProject } = useTasks();
  const health = useProjectHealth(now)(project);
  const goal = goalOf(project, goals);

  return (
    <>
      {goal ? (
        <Pressable role="link" accessibilityHint="Opens the goal" onPress={() => router.push(`/goals/${goal.id}` as never)}>
          <ThemedText type="small" themeColor="textSecondary">
            Goal: <ThemedText type="small" style={{ color: theme.accent }}>{goal.name}</ThemedText>
          </ThemedText>
        </Pressable>
      ) : null}
      {project.deadlineOn ? (
        <ThemedText type="small" themeColor="textSecondary">
          Deadline: {formatDay(project.deadlineOn, null, now)}
        </ThemedText>
      ) : null}
      {health ? <ProjectHealthLine health={health} /> : null}
      {project.completedAt ? (
        <ThemedText type="smallBold">Completed · {formatDay(localDay(new Date(project.completedAt)), null, now)}</ThemedText>
      ) : null}
      <CompleteControl
        kind="project"
        completed={project.completedAt !== null}
        question={
          openCount > 0
            ? `${openCount} ${openCount === 1 ? 'task is still open. It stays' : 'tasks are still open. They stay'} open, without the project's priority.`
            : null
        }
        onComplete={async () => {
          await completeProject(project.id);
          showUndo(`Completed "${project.name}"`, () => void undoCompleteProject(project.id));
        }}
        onReopen={() => reopenProject(project.id)}>
        {project.completedAt ? null : (
          <Pressable role="button" hitSlop={8} onPress={onAdd} style={styles.link}>
            <ThemedText type="small" style={{ color: theme.accent }}>
              Add tasks
            </ThemedText>
          </Pressable>
        )}
      </CompleteControl>
    </>
  );
}

/** One project (S-25): its health and tasks; a capture here joins it. */
export default function ProjectScreen() {
  const theme = useTheme();
  const { id } = useLocalSearchParams<{ id: string }>();
  const { tasks, projects, loaded, removeProject, restoreProject } = useTasks();
  const [mode, setMode] = useState<'view' | 'edit' | 'add'>('view');
  const now = new Date();

  const project = projects.find((p) => p.id === id && !p.deletedAt);
  const { open, completed } = project ? projectTasks(tasks, projects, project.id, now) : { open: [], completed: [] };

  async function remove(row: Project) {
    await removeProject(row.id);
    showUndo(`Deleted project "${row.name}"`, () => void restoreProject(row.id));
    goBack();
  }

  return (
    <TaskScreen
      projectId={project?.id}
      header={
        <View style={styles.header}>
          <View style={styles.topRow}>
            <Pressable role="link" onPress={goBack}>
              <ThemedText type="small" style={{ color: theme.accent }}>
                ‹ Projects
              </ThemedText>
            </Pressable>
            {project && mode === 'view' ? (
              <Pressable role="button" onPress={() => setMode('edit')}>
                <ThemedText type="small" style={{ color: theme.accent }}>
                  Edit
                </ThemedText>
              </Pressable>
            ) : null}
          </View>
          <ThemedText type="subtitle">{project?.name ?? 'Project'}</ThemedText>
          {project && mode === 'view' ? (
            <ProjectHeader project={project} openCount={open.length} onAdd={() => setMode('add')} />
          ) : null}
        </View>
      }>
      {!project ? (
        loaded ? (
          <ThemedView type="backgroundElement" style={styles.empty}>
            <ThemedText type="smallBold">Project not found</ThemedText>
            <ThemedText type="small" themeColor="textSecondary">
              It may have been deleted on another device.
            </ThemedText>
          </ThemedView>
        ) : null
      ) : mode === 'edit' ? (
        <ProjectForm key={project.id} kind="project" row={project} onDone={() => setMode('view')} onDelete={() => remove(project)} />
      ) : mode === 'add' ? (
        <AddTasks project={project} onDone={() => setMode('view')} />
      ) : (
        <>
          {open.map((task) => (
            <TaskRow key={task.id} task={task} now={now} />
          ))}
          {open.length === 0 ? (
            <ThemedView type="backgroundElement" style={styles.empty}>
              <ThemedText type="smallBold">No open tasks</ThemedText>
              <ThemedText type="small" themeColor="textSecondary">
                {project.completedAt
                  ? 'This project is completed.'
                  : 'Complete the project, add tasks you already have, or type below to capture one into it.'}
              </ThemedText>
            </ThemedView>
          ) : null}
          {completed.length > 0 ? (
            <ThemedView style={styles.section}>
              <ThemedText type="smallBold" themeColor="textSecondary">
                Completed in the last 7 days
              </ThemedText>
              {completed.map((task) => (
                <TaskRow key={task.id} task={task} now={now} />
              ))}
            </ThemedView>
          ) : null}
        </>
      )}
    </TaskScreen>
  );
}

const styles = StyleSheet.create({
  header: {
    gap: Spacing.two,
  },
  topRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
  },
  link: {
    paddingRight: Spacing.three,
  },
  empty: {
    gap: Spacing.one,
    padding: Spacing.three,
    borderRadius: Spacing.three,
  },
  section: {
    gap: Spacing.one,
    paddingTop: Spacing.four,
  },
});
