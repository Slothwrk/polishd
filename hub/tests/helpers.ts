import { createExecutionContext, waitOnExecutionContext } from "cloudflare:test";

export async function dispatchWorker<TEnv>(
  worker: ExportedHandler<TEnv>,
  request: Request,
  env: TEnv,
): Promise<Response> {
  if (!worker.fetch) {
    throw new Error("Worker does not export a fetch handler");
  }
  const ctx = createExecutionContext();
  const res = await worker.fetch(request as Request<unknown, IncomingRequestCfProperties>, env, ctx);
  await waitOnExecutionContext(ctx);
  return res;
}
