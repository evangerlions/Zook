import type { PoolClient } from "pg";

function connectWhileActive(connect: () => Promise<PoolClient>, signal: AbortSignal): Promise<PoolClient> {
  signal.throwIfAborted();
  return new Promise((resolve, reject) => {
    const abort = () => reject(signal.reason);
    signal.addEventListener("abort", abort, { once: true });
    void connect().then(client => {
      signal.removeEventListener("abort", abort);
      // pg cannot remove a queued checkout. Release it before doing any SQL.
      if (signal.aborted) {
        client.release();
        reject(signal.reason);
      } else resolve(client);
    }, error => {
      signal.removeEventListener("abort", abort);
      reject(error);
    });
  });
}

export async function withPostgresCreditClient<T>(
  connect: () => Promise<PoolClient>,
  signal: AbortSignal | undefined,
  work: (client: PoolClient) => Promise<T>,
): Promise<T> {
  const client = await (signal ? connectWhileActive(connect, signal) : connect());
  let discarded = false;
  const abort = () => {
    discarded = true;
    // Close the connection so PostgreSQL can roll back and release a pending lock.
    client.release(true);
  };
  signal?.addEventListener("abort", abort, { once: true });
  try {
    signal?.throwIfAborted();
    return await work(client);
  } finally {
    signal?.removeEventListener("abort", abort);
    if (!discarded) client.release();
  }
}
