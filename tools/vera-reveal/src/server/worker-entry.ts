/**
 * Cloudflare Workers entrypoint wrapping vinext's App Router entry so static
 * ASSETS and env bindings are available inside every /api/* route handler.
 */

import handler from "vinext/server/app-router-entry";

import { setWorkerEnv, type ServerPortEnv } from "./graph-store";

interface WorkerHandler {
	fetch(request: Request, env: ServerPortEnv, ctx: unknown): Promise<Response>;
}

const vinextHandler = handler as unknown as WorkerHandler;

export default {
	fetch(request: Request, env: ServerPortEnv, ctx: unknown): Promise<Response> {
		setWorkerEnv(env);
		return vinextHandler.fetch(request, env, ctx);
	},
};
