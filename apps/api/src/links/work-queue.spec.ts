import { WorkQueue } from './work-queue.js';

/** A piece of work that finishes when the test says so. */
function held() {
  let release = () => {};
  const done = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { work: vi.fn(() => done), release };
}

describe('WorkQueue', () => {
  it('runs a few at a time and the rest as places come free', async () => {
    const queue = new WorkQueue(2, 10);
    const jobs = [held(), held(), held()];
    for (const job of jobs) expect(queue.add(job.work)).toBe(true);

    expect(jobs.map((job) => job.work.mock.calls.length)).toEqual([1, 1, 0]);
    jobs[0]?.release();
    await vi.waitFor(() => expect(jobs[2]?.work).toHaveBeenCalledOnce());

    jobs[1]?.release();
    jobs[2]?.release();
    await queue.idle();
  });

  it('takes no more when the line is full', async () => {
    const queue = new WorkQueue(1, 1);
    const [running, waiting, refused] = [held(), held(), held()];
    expect(queue.add(running.work)).toBe(true);
    expect(queue.add(waiting.work)).toBe(true);
    expect(queue.add(refused.work)).toBe(false);

    running.release();
    waiting.release();
    await queue.idle();
    expect(refused.work).not.toHaveBeenCalled();
  });

  it('moves on when a piece of work fails', async () => {
    const queue = new WorkQueue(1, 5);
    const after = vi.fn(() => Promise.resolve());
    queue.add(() => Promise.reject(new Error('boom')));
    queue.add(after);
    await queue.idle();
    expect(after).toHaveBeenCalledOnce();
  });
});
