/** 创建一个串行队列；读改写同一个文件的任务需排队，否则并行调用会互相覆盖。 */
export const createQueue = (): (<T>(task: () => Promise<T>) => Promise<T>) => {
  let last: Promise<unknown> = Promise.resolve();
  return (task) => {
    const runAfter = async (previous: Promise<unknown>) => {
      try {
        await previous;
      } catch {
        // 前一次失败已由其调用方处理，不影响本次任务。
      }
      return task();
    };
    const pending = runAfter(last);
    last = pending;
    return pending;
  };
};
