// Work that runs after an agent function (kairos-mcp, task-chat) has replied: the AI sort of tasks
// the agent created. A failure is logged and never reaches the caller: its tasks are already saved,
// and the ai-sort sweep retries.

type Runtime = { waitUntil(p: Promise<unknown>): void };

/** Starts `work` after the reply when the runtime allows it (Supabase background tasks), else waits. */
export async function inBackground(
  work: () => Promise<unknown>,
  what: string,
  runtime: Runtime | undefined = (globalThis as { EdgeRuntime?: Runtime }).EdgeRuntime,
): Promise<void> {
  const safe = (async () => {
    try {
      await work();
    } catch (error) {
      console.error(`${what} failed (the sweep retries)`, error instanceof Error ? error.message : error);
    }
  })();
  if (runtime?.waitUntil) runtime.waitUntil(safe);
  else await safe;
}
