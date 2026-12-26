import { init } from "./infrastructure/runtime/init.ts";
import { startAlipayRecovery } from "./services/ainovel-alipay-recovery.ts";
import { createApiHttpServer } from "./api-http-server.ts";

const port = Number(process.env.PORT ?? 3100);
const runtime = await init({
  serviceName: "api",
  emitLogs: true,
});
const alipayRecovery = startAlipayRecovery(
  () => runtime.services.aiNovelBillingService.alipay.recoverOrders(), runtime.logger,
);
const server = createApiHttpServer(runtime);

server.listen(port, () => {
  runtime.logger.info("api started", {
    path: "bootstrap",
    statusCode: 200,
  });
});

let stopping = false;
for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.once(signal, () => {
    if (stopping) return;
    stopping = true;
    const recoveryStopped = alipayRecovery.stop();
    server.close(() => {
      void recoveryStopped.then(() => runtime.close())
        .then(() => process.exit(0), () => process.exit(1));
    });
  });
}
