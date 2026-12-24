/** 下载类批量任务的并发数；兼顾速度与对月维服务的压力。 */
export const DOWNLOAD_CONCURRENCY = 6;

/** 以有限并发处理全部元素，结果顺序与输入一致；任一任务抛错时整体抛出。 */
export const mapConcurrent = async <T, R>(
  items: readonly T[],
  limit: number,
  task: (item: T) => Promise<R>,
): Promise<R[]> => {
  const results = new Array<R>(items.length);
  // 所有任务共用一个迭代器，各自取下一个未处理的元素。
  const pending = items.entries();
  const work = async (): Promise<void> => {
    for (const [index, item] of pending) results[index] = await task(item);
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, work));
  return results;
};
