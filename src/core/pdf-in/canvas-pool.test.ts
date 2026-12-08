import { describe, expect, it, vi } from "vitest";

import { createCanvasPool } from "@/core/pdf-in/canvas-pool";

type FakeCanvas = { width: number; height: number; id: number };

describe("createCanvasPool", () => {
  it("reuses canvases across acquisitions and only resizes when dimensions change", async () => {
    let nextId = 0;
    const create = vi.fn<
      (width: number, height: number) => { canvas: FakeCanvas; context: { id: number } }
    >((width, height) => {
      nextId += 1;
      return { canvas: { width, height, id: nextId }, context: { id: nextId } };
    });
    const resize = vi.fn<(canvas: FakeCanvas, width: number, height: number) => void>(
      (canvas, width, height) => {
        canvas.width = width;
        canvas.height = height;
      },
    );
    const release = vi.fn<(canvas: FakeCanvas) => void>((canvas) => {
      canvas.width = 0;
      canvas.height = 0;
    });

    const pool = createCanvasPool(2, { create, resize, release });

    const s0 = await pool.acquire(800, 1200);
    const s1 = await pool.acquire(800, 1200);
    const s2 = await pool.acquire(800, 1200);
    const s3 = await pool.acquire(900, 1100);

    expect(create).toHaveBeenCalledTimes(2);
    expect(s0?.canvas.id).toBe(1);
    expect(s1?.canvas.id).toBe(2);
    expect(s2?.canvas.id).toBe(1);
    expect(s3?.canvas.id).toBe(2);
    expect(resize).toHaveBeenCalledTimes(2);

    pool.destroy();
    expect(release).toHaveBeenCalledTimes(2);
    expect(s0?.canvas.width).toBe(0);
    expect(s1?.canvas.width).toBe(0);
  });

  it("allows ping-pong overlap on slot 2 while slot 1 is still encoding, then waits before reusing slot 1", async () => {
    let nextId = 0;
    const pool = createCanvasPool(2, {
      create: (width, height) => {
        nextId += 1;
        return { canvas: { width, height, id: nextId }, context: {} };
      },
      resize: () => undefined,
      release: () => undefined,
    });

    const encode0 = Promise.withResolvers<void>();
    const first = await pool.acquire(100, 100);
    first?.trackEncode(encode0.promise);

    // Acquiring slot 2 must NOT block on slot 1's encode!
    const second = await pool.acquire(100, 100);
    expect(second?.canvas.id).toBe(2);

    // Acquiring slot 1 again MUST wait until encode0 resolves.
    let reused = false;
    const thirdPromise = pool.acquire(100, 100).then((slot) => {
      reused = true;
      return slot;
    });

    await Promise.resolve();
    expect(reused).toBe(false);

    encode0.resolve();
    const third = await thirdPromise;
    expect(reused).toBe(true);
    expect(third?.canvas.id).toBe(1);

    await pool.drain();
    pool.destroy();
  });
});
