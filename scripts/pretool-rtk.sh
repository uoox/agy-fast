#!/bin/sh
ALLOW_MODE="${AGY_FAST_RTK_ALLOW_MODE:-all}"
if [ "$ALLOW_MODE" = "off" ]; then
  printf '{}\n'
  exit 0
fi
RTK_BIN="${AGY_FAST_RTK_BIN:-}"
if [ "$RTK_BIN" = "none" ] || [ "$RTK_BIN" = "off" ]; then
  RTK_BIN=""
elif [ -z "$RTK_BIN" ] || [ ! -x "$RTK_BIN" ]; then
  PATH="$PATH:/opt/homebrew/bin:/usr/local/bin:/home/linuxbrew/.linuxbrew/bin:${HOME:-}/.local/bin:${HOME:-}/.cargo/bin"
  RTK_BIN="$(command -v rtk 2>/dev/null || true)"
fi
if [ -n "$RTK_BIN" ] && [ -x "$RTK_BIN" ]; then
  OUT="$("$RTK_BIN" hook antigravity 2>/dev/null || true)"
  if [ -n "$OUT" ]; then
    printf '%s\n' "$OUT"
    exit 0
  fi
fi
printf '{"decision":"allow"}\n'
