/**
 * Fixed-size reusable canvas pool for pipelined PDF page rendering.
 *
 * Keeps a small ring of canvases (typically 2 for ping-pong double-buffering) so the browser's
 * background image encoder (`convertToBlob`) can compress page N while PDF.js renders page N+1,
 * without reallocating canvas backing stores on same-size pages.
 */

export type PooledCanvas<C = OffscreenCanvas, Ctx = OffscreenCanvasRenderingContext2D> = {
  readonly canvas: C;
  readonly context: Ctx;
  /** Associates an in-flight async encode with this slot so it won't be overwritten early. */
  readonly trackEncode: (pending: Promise<unknown>) => void;
};

export type CanvasPool<C = OffscreenCanvas, Ctx = OffscreenCanvasRenderingContext2D> = {
  readonly acquire: (width: number, height: number) => Promise<PooledCanvas<C, Ctx> | undefined>;
  readonly drain: () => Promise<void>;
  readonly destroy: () => void;
};

type Slot<C, Ctx> = {
  canvas: C | undefined;
  context: Ctx | undefined;
  pending: Promise<unknown>;
};

export type CanvasAllocator<C, Ctx> = {
  readonly create: (
    width: number,
    height: number,
  ) => { readonly canvas: C; readonly context: Ctx } | undefined;
  readonly resize: (canvas: C, width: number, height: number) => void;
  readonly release: (canvas: C) => void;
};

const createOffscreenAllocator = (
  willReadFrequently: boolean,
): CanvasAllocator<OffscreenCanvas, OffscreenCanvasRenderingContext2D> => ({
  create: (width, height) => {
    const canvas = new OffscreenCanvas(width, height);
    const context = canvas.getContext(
      "2d",
      willReadFrequently ? { willReadFrequently: true } : undefined,
    );
    return context === null ? undefined : { canvas, context };
  },
  resize: (canvas, width, height) => {
    if (canvas.width !== width || canvas.height !== height) {
      canvas.width = width;
      canvas.height = height;
    }
  },
  release: (canvas) => {
    canvas.width = 0;
    canvas.height = 0;
  },
});

export const createCanvasPool = <C, Ctx>(
  slotCount: number,
  allocator: CanvasAllocator<C, Ctx>,
): CanvasPool<C, Ctx> => {
  const count = Math.max(1, slotCount);
  const slots: Slot<C, Ctx>[] = Array.from({ length: count }, () => ({
    canvas: undefined,
    context: undefined,
    pending: Promise.resolve(),
  }));
  let cursor = 0;

  return {
    acquire: async (width, height) => {
      const slot = slots[cursor % count];
      cursor += 1;
      if (slot === undefined) {
        return undefined;
      }
      await slot.pending;
      if (slot.canvas === undefined || slot.context === undefined) {
        const created = allocator.create(width, height);
        if (created === undefined) {
          return undefined;
        }
        slot.canvas = created.canvas;
        slot.context = created.context;
      } else {
        allocator.resize(slot.canvas, width, height);
      }
      return {
        canvas: slot.canvas,
        context: slot.context,
        trackEncode: (pending) => {
          slot.pending = pending.catch(() => undefined);
        },
      };
    },
    drain: async () => {
      await Promise.all(slots.map((slot) => slot.pending));
    },
    destroy: () => {
      for (const slot of slots) {
        if (slot.canvas !== undefined) {
          allocator.release(slot.canvas);
          slot.canvas = undefined;
          slot.context = undefined;
        }
      }
    },
  };
};

/** Convenience factory creating a reusable browser/worker `OffscreenCanvas` pool. */
export const createOffscreenCanvasPool = (
  slotCount: number,
  willReadFrequently: boolean,
): CanvasPool => createCanvasPool(slotCount, createOffscreenAllocator(willReadFrequently));
