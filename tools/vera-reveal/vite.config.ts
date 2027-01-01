import process from "node:process";
import { cloudflare } from "@cloudflare/vite-plugin";
import { defineConfig, type PluginOption } from "vite";
import vinext from "vinext";

const plugins: PluginOption[] = [vinext()];

// Skip Cloudflare workerd plugin in Vitest and local loopback-bridge dev so
// ephemeral VERA_REVEAL_BRIDGE_TOKEN never touches disk. Builds and static runs use workerd.
if (process.env["VITEST"] === undefined && process.env["VERA_REVEAL_MODE"] !== "local") {
	plugins.push(
		cloudflare({
			viteEnvironment: { name: "rsc", childEnvironments: ["ssr"] },
		}),
	);
}

/**
 * Vite configuration for the VERA Reveal vinext application.
 */
export default defineConfig({
	plugins,
	worker: {
		format: "es",
	},
});
