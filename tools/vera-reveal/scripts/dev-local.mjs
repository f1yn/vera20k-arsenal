import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const bridgePort = 9742;
const bridgeUrl = `http://127.0.0.1:${bridgePort}`;
const token = randomBytes(32).toString("hex");
const pythonExecutable = process.env.PYTHON ?? "python3";
const upstreamRoot = process.env.VERA20K_ROOT ?? path.resolve(repoRoot, "../../..");

function sleep(ms) {
	return new Promise((resolve) => {
		setTimeout(resolve, ms);
	});
}

async function waitForBridge(bridgeProcess) {
	const deadline = Date.now() + 15_000;
	while (Date.now() < deadline) {
		if (bridgeProcess.exitCode !== null) {
			throw new Error("local bridge exited before becoming healthy");
		}
		try {
			const response = await fetch(`${bridgeUrl}/health`, {
				headers: { "X-Vera-Reveal-Token": token },
			});
			if (response.ok) {
				return;
			}
		} catch {
			// Bridge is still starting.
		}
		await sleep(150);
	}
	throw new Error("local bridge health check timed out");
}

async function main() {
	const cacheDir = path.join(repoRoot, ".cache", "reveal");
	const bridgeProcess = spawn(
		pythonExecutable,
		[
			"-m",
			"indexer.local_bridge",
			"--root",
			upstreamRoot,
			"--cache-dir",
			cacheDir,
			"--host",
			"127.0.0.1",
			"--port",
			String(bridgePort),
		],
		{
			cwd: repoRoot,
			env: {
				...process.env,
				PYTHONPATH: repoRoot,
				VERA_REVEAL_BRIDGE_TOKEN: token,
				VERA20K_ROOT: upstreamRoot,
			},
			stdio: "inherit",
		},
	);
	let devProcess = null;
	let shuttingDown = false;
	const shutdown = (exitCode) => {
		if (shuttingDown) {
			return;
		}
		shuttingDown = true;
		if (devProcess !== null && devProcess.exitCode === null) {
			devProcess.kill("SIGTERM");
		}
		if (bridgeProcess.exitCode === null) {
			bridgeProcess.kill("SIGTERM");
		}
		if (typeof exitCode === "number") {
			process.exitCode = exitCode;
		}
	};
	process.on("SIGINT", () => shutdown(0));
	process.on("SIGTERM", () => shutdown(0));
	bridgeProcess.on("exit", (code) => {
		if (!shuttingDown) {
			shutdown(code ?? 1);
		}
	});
	try {
		await waitForBridge(bridgeProcess);
		const devHost = process.env.VERA_REVEAL_DEV_HOST;
		const devArgs = [
			path.join(repoRoot, "node_modules", "vite", "bin", "vite.js"),
			"dev",
			...(devHost ? ["--host", devHost] : []),
		];
		devProcess = spawn(process.execPath, devArgs, {
			cwd: repoRoot,
			env: {
				...process.env,
				VERA_REVEAL_MODE: "local",
				VERA_REVEAL_BRIDGE_URL: bridgeUrl,
				VERA_REVEAL_BRIDGE_TOKEN: token,
			},
			stdio: "inherit",
		});
		devProcess.on("exit", (code) => {
			shutdown(code ?? 0);
		});
	} catch (error) {
		shutdown(1);
		throw error;
	}
}

main().catch((error) => {
	const message = error instanceof Error ? error.message : "dev-local launcher failed";
	process.stderr.write(`${message}\n`);
	process.exitCode = 1;
});
