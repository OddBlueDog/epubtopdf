import { fc, test } from "@fast-check/vitest";
import { describe, expect, it } from "vitest";

import { DEFAULT_PDF_TO_EPUB_SETTINGS } from "@/core/pdf-to-epub-settings";
import type { ConversionSettings } from "@/core/settings";
import { DEFAULT_SETTINGS } from "@/core/settings";
import { isPermanentFailure } from "@/features/converter/model/job";
import type { QueueAction, QueueState } from "@/features/converter/model/queue-reducer";
import { createInitialQueue, queueReducer } from "@/features/converter/model/queue-reducer";

const file = (name: string): File => new File(["x"], name);

const withJobs = (...ids: string[]): QueueState<ConversionSettings> =>
  queueReducer(createInitialQueue<ConversionSettings>(), {
    type: "add",
    direction: "epub-to-pdf",
    jobs: ids.map((id) => ({ id, file: file(`${id}.epub`) })),
    settings: DEFAULT_SETTINGS,
  });

const done = {
  kind: "done",
  output: new Blob(),
  settingsKey: "k",
  title: undefined,
  authors: [],
  durationMs: 1,
} as const;

describe("queueReducer", () => {
  it("adds jobs queued and selected, preserving order", () => {
    const state = withJobs("a", "b");
    expect(state.jobs.map((job) => [job.id, job.direction, job.status.kind, job.selected])).toEqual(
      [
        ["a", "epub-to-pdf", "queued", true],
        ["b", "epub-to-pdf", "queued", true],
      ],
    );
  });

  it("works identically for pdf-to-epub settings", () => {
    const state = queueReducer(createInitialQueue(), {
      type: "add",
      direction: "pdf-to-epub",
      jobs: [{ id: "p1", file: file("thesis.pdf") }],
      settings: DEFAULT_PDF_TO_EPUB_SETTINGS,
    });
    expect(state.jobs[0]).toMatchObject({
      id: "p1",
      direction: "pdf-to-epub",
      status: { kind: "queued", settings: DEFAULT_PDF_TO_EPUB_SETTINGS },
    });
  });

  it("walks a job through its lifecycle", () => {
    let state = withJobs("a");
    state = queueReducer(state, { type: "started", id: "a" });
    expect(state.jobs[0]?.status).toMatchObject({ kind: "converting", progress: 0 });
    state = queueReducer(state, { type: "progress", id: "a", stage: "rendering", progress: 0.5 });
    expect(state.jobs[0]?.status).toMatchObject({
      kind: "converting",
      stage: "rendering",
      progress: 0.5,
    });
    state = queueReducer(state, { type: "finished", id: "a", status: done });
    expect(state.jobs[0]?.status.kind).toBe("done");
  });

  it("ignores stale progress for jobs that are not converting", () => {
    const state = withJobs("a");
    expect(
      queueReducer(state, { type: "progress", id: "a", stage: "images", progress: 0.3 }),
    ).toEqual(state);
  });

  it("requeues finished jobs with new settings", () => {
    let state = queueReducer(withJobs("a"), { type: "finished", id: "a", status: done });
    state = queueReducer(state, {
      type: "requeue",
      ids: ["a"],
      settings: { ...DEFAULT_SETTINGS, marginMm: 3 },
    });
    expect(state.jobs[0]?.status).toMatchObject({ kind: "queued", settings: { marginMm: 3 } });
  });

  it("classifies permanent EPUB and PDF failures accurately", () => {
    expect(isPermanentFailure({ kind: "failed", code: "drm-protected", message: "" })).toBe(true);
    expect(isPermanentFailure({ kind: "failed", code: "password-protected", message: "" })).toBe(
      true,
    );
    expect(isPermanentFailure({ kind: "failed", code: "invalid-pdf", message: "" })).toBe(true);
    expect(isPermanentFailure({ kind: "failed", code: "render-failed", message: "" })).toBe(false);
  });

  const action: fc.Arbitrary<QueueAction<ConversionSettings>> = fc.oneof(
    fc.record({
      type: fc.constant("select" as const),
      id: fc.constantFrom("a", "b", "c", "z"),
      selected: fc.boolean(),
    }),
    fc.record({ type: fc.constant("selectAll" as const), selected: fc.boolean() }),
    fc.record({
      type: fc.constant("remove" as const),
      ids: fc.array(fc.constantFrom("a", "b", "c", "z")),
    }),
    fc.record({ type: fc.constant("started" as const), id: fc.constantFrom("a", "b", "c") }),
  );

  test.prop([fc.array(action, { maxLength: 20 })])(
    "never invents, duplicates or reorders jobs",
    (actions) => {
      const final = actions.reduce(
        (state, next) => queueReducer(state, next),
        withJobs("a", "b", "c"),
      );
      const ids = final.jobs.map((job) => job.id);
      expect(new Set(ids).size).toBe(ids.length);
      expect(ids).toEqual(["a", "b", "c"].filter((id) => ids.includes(id)));
    },
  );

  test.prop([fc.array(action, { maxLength: 20 }), fc.boolean()])(
    "selectAll always wins over prior selection",
    (actions, selected) => {
      const state = queueReducer(
        actions.reduce((current, next) => queueReducer(current, next), withJobs("a", "b", "c")),
        {
          type: "selectAll",
          selected,
        },
      );
      expect(state.jobs.every((job) => job.selected === selected)).toBe(true);
    },
  );
});
