/** 下载类批量任务的并发数；兼顾速度与对月维服务的压力。 */
export const DOWNLOAD_CONCURRENCY = 6;

/** 批量任务的取消信号与进度回调。 */
export interface TaskControl {
  signal?: AbortSignal;
  onProgress?: (done: number, total: number) => void;
}

/**
 * 以有限并发处理全部元素，结果顺序与输入一致；任一任务抛错时整体抛出。
 * 取消后不再开始新的任务，已经开始的会执行完。
 */
export const mapConcurrent = async <T, R>(
  items: readonly T[],
  limit: number,
  task: (item: T) => Promise<R>,
  { signal, onProgress }: TaskControl = {},
): Promise<R[]> => {
  const results = new Array<R>(items.length);
  let done = 0;
  // 所有任务共用一个迭代器，各自取下一个未处理的元素。
  const pending = items.entries();
  const work = async (): Promise<void> => {
    for (const [index, item] of pending) {
      signal?.throwIfAborted();
      results[index] = await task(item);
      done += 1;
      onProgress?.(done, items.length);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, work));
  return results;
};
