import type { ConversionDirection } from "@/core/conversion-direction";
import type { ConversionStage } from "@/core/convert";
import type { ConversionJob, JobId, JobStatus } from "@/features/converter/model/job";

export type QueueState<S = unknown> = {
  readonly jobs: readonly ConversionJob<S>[];
};

export type QueueAction<S = unknown> =
  | {
      readonly type: "add";
      readonly direction: ConversionDirection;
      readonly jobs: readonly { readonly id: JobId; readonly file: File }[];
      readonly settings: S;
    }
  | {
      readonly type: "requeue";
      readonly ids: readonly JobId[];
      readonly settings: S;
    }
  | { readonly type: "started"; readonly id: JobId }
  | {
      readonly type: "progress";
      readonly id: JobId;
      readonly stage: ConversionStage;
      readonly progress: number;
    }
  | { readonly type: "finished"; readonly id: JobId; readonly status: JobStatus<S> }
  | { readonly type: "remove"; readonly ids: readonly JobId[] }
  | { readonly type: "select"; readonly id: JobId; readonly selected: boolean }
  | { readonly type: "selectAll"; readonly selected: boolean };

export const createInitialQueue = <S>(): QueueState<S> => ({ jobs: [] });

const updateJob = <S>(
  state: QueueState<S>,
  id: JobId,
  update: (job: ConversionJob<S>) => ConversionJob<S>,
): QueueState<S> => ({
  jobs: state.jobs.map((job) => (job.id === id ? update(job) : job)),
});

/** Pure state transitions for a conversion queue. Side effects live in `useConversionQueue`. */
export const queueReducer = <S>(state: QueueState<S>, action: QueueAction<S>): QueueState<S> => {
  switch (action.type) {
    case "add":
      return {
        jobs: [
          ...state.jobs,
          ...action.jobs.map(({ id, file }): ConversionJob<S> => ({
            id,
            direction: action.direction,
            file,
            selected: true,
            status: { kind: "queued", settings: action.settings },
          })),
        ],
      };
    case "requeue": {
      const ids = new Set(action.ids);
      return {
        jobs: state.jobs.map((job) =>
          ids.has(job.id) ? { ...job, status: { kind: "queued", settings: action.settings } } : job,
        ),
      };
    }
    case "started":
      return updateJob(state, action.id, (job) =>
        job.status.kind === "queued"
          ? {
              ...job,
              status: {
                kind: "converting",
                settings: job.status.settings,
                stage: "reading",
                progress: 0,
              },
            }
          : job,
      );
    case "progress":
      return updateJob(state, action.id, (job) =>
        job.status.kind === "converting"
          ? { ...job, status: { ...job.status, stage: action.stage, progress: action.progress } }
          : job,
      );
    case "finished":
      return updateJob(state, action.id, (job) => ({ ...job, status: action.status }));
    case "remove": {
      const ids = new Set(action.ids);
      return { jobs: state.jobs.filter((job) => !ids.has(job.id)) };
    }
    case "select":
      return updateJob(state, action.id, (job) => ({ ...job, selected: action.selected }));
    case "selectAll":
      return { jobs: state.jobs.map((job) => ({ ...job, selected: action.selected })) };
  }
};
