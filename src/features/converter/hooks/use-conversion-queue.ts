import { useCallback, useEffect, useMemo, useReducer, useRef } from "react";

import { ConversionError } from "@/core/errors";
import type { ConversionAdapter } from "@/features/converter/lib/adapters";
import type { ConversionTask } from "@/features/converter/lib/convert-in-worker";
import type { CompletedJob, ConversionJob, JobId, JobStatus } from "@/features/converter/model/job";
import { isActive, isCompleted } from "@/features/converter/model/job";
import { createInitialQueue, queueReducer } from "@/features/converter/model/queue-reducer";

/** Each conversion is CPU-heavy; a couple in parallel keeps the UI responsive. */
const MAX_CONCURRENT = Math.max(
  1,
  Math.min(3, Math.floor((navigator.hardwareConcurrency || 2) / 2)),
);

export type ConversionQueue<S = unknown> = {
  readonly jobs: readonly ConversionJob<S>[];
  readonly completed: readonly CompletedJob<S>[];
  /** Completed jobs whose output was produced with different settings than the current ones. */
  readonly outdated: readonly CompletedJob<S>[];
  readonly activeCount: number;
  /** Adds matching files, returning how many were rejected for having the wrong format. */
  readonly addFiles: (files: readonly File[]) => {
    readonly accepted: number;
    readonly rejected: number;
  };
  readonly reconvert: (ids: readonly JobId[]) => void;
  readonly remove: (ids: readonly JobId[]) => void;
  readonly setSelected: (id: JobId, selected: boolean) => void;
  readonly setAllSelected: (selected: boolean) => void;
};

/** Waits for a task and maps its outcome to a final job status. Cancellation reports nothing. */
const settle = async <S>(
  task: ConversionTask,
  settings: S,
  computeSettingsKey: (settings: S) => string,
  report: (status: JobStatus<S>) => void,
): Promise<void> => {
  const startedAt = performance.now();
  try {
    const { output, title, authors } = await task.result;
    report({
      kind: "done",
      output,
      title,
      authors,
      settingsKey: computeSettingsKey(settings),
      durationMs: performance.now() - startedAt,
    });
  } catch (error) {
    if (error instanceof ConversionError && error.code === "cancelled") {
      return;
    }
    report({
      kind: "failed",
      code: error instanceof ConversionError ? error.code : "render-failed",
      message: error instanceof Error ? error.message : "Conversion failed.",
    });
  }
};

export const useConversionQueue = <S>(
  settings: S,
  adapter: ConversionAdapter<S>,
): ConversionQueue<S> => {
  const [state, dispatch] = useReducer(queueReducer<S>, undefined, createInitialQueue<S>);
  const tasks = useRef(new Map<JobId, ConversionTask>());

  // Scheduler: start queued jobs whenever a slot is free.
  useEffect(() => {
    const running = state.jobs.filter((job) => job.status.kind === "converting").length;
    const startable = state.jobs
      .filter((job) => job.status.kind === "queued")
      .slice(0, MAX_CONCURRENT - running);

    for (const job of startable) {
      if (job.status.kind !== "queued" || tasks.current.has(job.id)) {
        continue;
      }
      const jobSettings = job.status.settings;
      const task = adapter.runInWorker(job.file, jobSettings, ({ stage, fraction }) => {
        dispatch({ type: "progress", id: job.id, stage, progress: fraction });
      });
      tasks.current.set(job.id, task);
      dispatch({ type: "started", id: job.id });

      void settle(task, jobSettings, adapter.settingsKey, (status) => {
        dispatch({ type: "finished", id: job.id, status });
      }).finally(() => {
        if (tasks.current.get(job.id) === task) {
          tasks.current.delete(job.id);
        }
      });
    }
  }, [adapter, state.jobs]);

  // Terminate any running workers when the component unmounts.
  useEffect(() => {
    const running = tasks.current;
    return () => {
      running.forEach((task) => {
        task.cancel();
      });
      running.clear();
    };
  }, []);

  const cancelTasks = useCallback((ids: readonly JobId[]) => {
    for (const id of ids) {
      tasks.current.get(id)?.cancel();
      tasks.current.delete(id);
    }
  }, []);

  const addFiles = useCallback(
    (files: readonly File[]) => {
      const accepted = files.filter((file) => adapter.isAcceptedFile(file));
      if (accepted.length > 0) {
        dispatch({
          type: "add",
          direction: adapter.direction,
          jobs: accepted.map((file) => ({ id: crypto.randomUUID(), file })),
          settings,
        });
      }
      return { accepted: accepted.length, rejected: files.length - accepted.length };
    },
    [adapter, settings],
  );

  const reconvert = useCallback(
    (ids: readonly JobId[]) => {
      cancelTasks(ids);
      dispatch({ type: "requeue", ids, settings });
    },
    [cancelTasks, settings],
  );

  const remove = useCallback(
    (ids: readonly JobId[]) => {
      cancelTasks(ids);
      dispatch({ type: "remove", ids });
    },
    [cancelTasks],
  );

  const setSelected = useCallback((id: JobId, selected: boolean) => {
    dispatch({ type: "select", id, selected });
  }, []);

  const setAllSelected = useCallback((selected: boolean) => {
    dispatch({ type: "selectAll", selected });
  }, []);

  const currentKey = adapter.settingsKey(settings);
  const completed = useMemo(() => state.jobs.filter(isCompleted), [state.jobs]);
  const outdated = useMemo(
    () => completed.filter((job) => job.status.settingsKey !== currentKey),
    [completed, currentKey],
  );

  return {
    jobs: state.jobs,
    completed,
    outdated,
    activeCount: state.jobs.filter(isActive).length,
    addFiles,
    reconvert,
    remove,
    setSelected,
    setAllSelected,
  };
};
