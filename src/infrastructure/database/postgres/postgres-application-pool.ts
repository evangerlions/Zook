import { Pool, type PoolClient, type PoolConfig } from "pg";
import { ApplicationError } from "../../../shared/errors.ts";

const CONNECTION_WAIT_MS = 5_000;
const IDLE_TRANSACTION_MS = 30_000;
type ConnectCallback = Parameters<Pool["connect"]>[0];

function databaseUnavailable(reason: "connection_timeout" | "connection_closed"): ApplicationError {
  return new ApplicationError(503, "SYS_DATABASE_UNAVAILABLE", "The database is temporarily unavailable. Please try again.", { reason });
}

function mapConnectError(error: Error | undefined): Error | undefined {
  if (error?.message === "timeout exceeded when trying to connect"
    || error?.message === "Connection terminated due to connection timeout") {
    return databaseUnavailable("connection_timeout");
  }
  return error;
}

export class PostgresApplicationPool extends Pool {
  constructor(config: Pick<PoolConfig, "connectionString" | "max" | "application_name">) {
    super({
      ...config,
      connectionTimeoutMillis: CONNECTION_WAIT_MS,
      idle_in_transaction_session_timeout: IDLE_TRANSACTION_MS,
    });
    const reported = new WeakSet<PoolClient>();
    const reportDisconnect = (error: Error, client: PoolClient) => {
      if (reported.has(client)) return;
      reported.add(client);
      const code = "code" in error && typeof error.code === "string" ? error.code : "unknown";
      console.warn(JSON.stringify({ event: "zook.postgres.connection_closed", code }));
    };
    // pg-pool removes its idle client listener during checkout.
    this.on("connect", (client: PoolClient) => client.on("error", error => reportDisconnect(error, client)));
    this.on("error", reportDisconnect);
  }

  override connect(): Promise<PoolClient>;
  override connect(callback: ConnectCallback): void;
  override connect(callback?: ConnectCallback): Promise<PoolClient> | void {
    if (callback) {
      return super.connect((error, client, release) => callback(mapConnectError(error), client, release));
    }
    return super.connect().catch(error => { throw mapConnectError(error); });
  }

  async withRequestClient<T>(work: (client: PoolClient) => Promise<T>): Promise<T> {
    const client = await this.connect();
    let connectionClosed = false;
    const disconnected = (error: Error) => {
      connectionClosed = true;
      // The server has already released its locks. Free the pool slot while the handler unwinds.
      client.release(error);
    };
    client.once("error", disconnected);
    try {
      return await work(client);
    } catch (error) {
      throw connectionClosed ? databaseUnavailable("connection_closed") : error;
    } finally {
      client.removeListener("error", disconnected);
      if (!connectionClosed) client.release();
    }
  }
}
