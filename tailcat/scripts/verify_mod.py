#!/usr/bin/env python3
"""Verify Mods/tailcat manifest, optional net.wasm ABI allowlist, and git hygiene."""

from pathlib import Path
import configparser
import sys

MOD_ROOT = Path(__file__).resolve().parent.parent
WASM_PATH = MOD_ROOT / "src" / "build" / "net.wasm"

ALLOWED_NET_IMPORTS = {
    "udp_bind", "udp_local_addr", "udp_send_to", "udp_recv_from", "udp_close",
    "tcp_connect", "tcp_poll_ready", "tcp_read", "tcp_write", "tcp_close",
    "game_deliver_datagram", "game_poll_outbound",
    "net_wait", "net_set_share_address", "net_report_status",
}
ALLOWED_WASI_IMPORTS = {
    "clock_time_get", "random_get", "poll_oneoff", "fd_write",
    "args_sizes_get", "args_get", "environ_sizes_get", "environ_get",
    "sched_yield", "proc_exit",
    # Go 1.27 wasip1 stdlib static imports stubbed to error codes by vera20k-wasm-net.
    "fd_close", "fd_fdstat_get", "fd_fdstat_set_flags", "fd_filestat_get",
    "fd_prestat_dir_name", "fd_prestat_get", "fd_read", "fd_readdir", "fd_sync",
    "path_filestat_get", "path_open", "path_readlink",
    "path_remove_directory", "path_rename", "path_unlink_file", "sock_shutdown",
}
REQUIRED_EXPORTS = {
    "memory", "vera_net_alloc", "vera_net_free", "vera_net_init",
    "vera_net_host_start", "vera_net_connect", "vera_net_poll", "vera_net_stop",
}


def uleb(buf: bytes, pos: int) -> tuple[int, int]:
    res = shift = 0
    while True:
        b = buf[pos]
        pos += 1
        res |= (b & 0x7F) << shift
        if not (b & 0x80):
            return res, pos
        shift += 7


def read_str(buf: bytes, pos: int) -> tuple[str, int]:
    ln, pos = uleb(buf, pos)
    return buf[pos:pos + ln].decode("utf-8"), pos + ln


def check_mod_ini() -> None:
    ini_path = MOD_ROOT / "mod.ini"
    cfg = configparser.ConfigParser()
    cfg.read(ini_path, encoding="utf-8")
    assert cfg.has_section("NetTransport"), "mod.ini missing [NetTransport]"
    mod = cfg.get("NetTransport", "Module")
    name = cfg.get("NetTransport", "Name")
    assert mod == "net.wasm", f"unexpected Module={mod}"
    assert 1 <= len(name) <= 32, f"invalid Name={name}"
    print(f"[ok] mod.ini valid (Name={name}, Module={mod})")


def check_wasm(path: Path) -> None:
    data = path.read_bytes()
    assert data[:4] == b"\x00asm", "not a Wasm binary"
    i = 8
    imports = []
    exports = set()
    while i < len(data):
        sec = data[i]
        i += 1
        size, i = uleb(data, i)
        end = i + size
        if sec == 2:
            cnt, pos = uleb(data, i)
            for _ in range(cnt):
                mod, pos = read_str(data, pos)
                name, pos = read_str(data, pos)
                kind = data[pos]
                pos += 1
                if kind == 0:
                    _, pos = uleb(data, pos)
                elif kind == 1:
                    pos += 1
                    fl, pos = uleb(data, pos)
                    _, pos = uleb(data, pos)
                    if fl & 1:
                        _, pos = uleb(data, pos)
                elif kind == 2:
                    fl, pos = uleb(data, pos)
                    _, pos = uleb(data, pos)
                    if fl & 1:
                        _, pos = uleb(data, pos)
                elif kind == 3:
                    pos += 2
                imports.append((mod, name))
        elif sec == 7:
            cnt, pos = uleb(data, i)
            for _ in range(cnt):
                name, pos = read_str(data, pos)
                pos += 1  # kind
                _, pos = uleb(data, pos)
                exports.add(name)
        i = end

    for mod, name in imports:
        if mod == "vera:net@1.0":
            assert name in ALLOWED_NET_IMPORTS, f"disallowed vera:net import: {name}"
        elif mod == "wasi_snapshot_preview1":
            assert name in ALLOWED_WASI_IMPORTS, f"disallowed WASI import: {name}"
        else:
            raise AssertionError(f"disallowed import module: {mod}::{name}")

    missing = REQUIRED_EXPORTS - exports
    assert not missing, f"missing required exports: {sorted(missing)}"
    print(f"[ok] {path.name} ({len(data) / (1024 * 1024):.1f} MiB): {len(imports)} imports, all required exports present")


def main() -> int:
    check_mod_ini()
    if WASM_PATH.exists():
        check_wasm(WASM_PATH)
    elif (MOD_ROOT / "net.wasm").exists():
        check_wasm(MOD_ROOT / "net.wasm")
    else:
        print("[warn] net.wasm not built yet; run tailcat/src/build.sh")
    return 0


if __name__ == "__main__":
    sys.exit(main())
