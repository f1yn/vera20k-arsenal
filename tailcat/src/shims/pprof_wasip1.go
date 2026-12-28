//go:build wasip1 && wasm

package tsweb

func addProfilingHandlers(d *DebugHandler) {
	// No pprof in wasip1/wasm builds.
}
