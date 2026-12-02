"""进程内有界任务队列：单 worker 串行，队列满即拒绝。

串行是硬约束：LibreOffice / Excel COM 都是单实例，并发写工作簿只会互相拖垮。
"""
import os
import queue
import sys
import threading

DEFAULT_CAPACITY = 8


class JobBusyError(ValueError):
    """队列已满：受理前拒绝，避免「受理了却排不到」。"""


class JobQueue:
    def __init__(self, capacity=None):
        self.capacity = capacity or int(os.getenv("BOM_JOB_QUEUE", DEFAULT_CAPACITY))
        self._queue = queue.Queue(maxsize=self.capacity)
        self._worker = None
        self._lock = threading.Lock()

    def qsize(self):
        return self._queue.qsize()

    def submit(self, job_id, task):
        try:
            self._queue.put_nowait((job_id, task))
        except queue.Full:
            raise JobBusyError(f"当前合并任务较多（队列 {self.capacity}），请稍后重试") from None
        with self._lock:
            if self._worker is None or not self._worker.is_alive():
                self._worker = threading.Thread(target=self._consume, name="bom-jobs", daemon=True)
                self._worker.start()

    def _consume(self):
        while True:
            job_id, task = self._queue.get()
            try:
                task()
            except Exception as exc:  # 任务自身负责失败交付，这里只兜底记录
                log("bom.job.unhandled", job_id=job_id, error=f"{type(exc).__name__}: {exc}")
            finally:
                self._queue.task_done()


def log(event, **fields):
    parts = [event] + [f"{key}={value}" for key, value in fields.items() if value is not None]
    print(" ".join(parts), file=sys.stderr, flush=True)
