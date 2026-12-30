"""Run the motion service.

    python -m specter_motion --engine mock
    python -m specter_motion --engine ardy                  # needs Llama access for text
    python -m specter_motion --engine ardy --no-text-encoder  # cached prompts / unconditioned
"""

from __future__ import annotations

import argparse
import logging
import os
import sys
import threading

from aiohttp import web

from .server import MotionService


def _exit_when_stdin_closes() -> None:
    """End with the program that started us, even across wsl.exe where signals do not travel."""

    def watch() -> None:
        try:
            while sys.stdin.buffer.read(4096):
                pass
        except (OSError, ValueError):
            pass
        os._exit(0)

    threading.Thread(target=watch, name="stdin-watch", daemon=True).start()


def main() -> None:
    p = argparse.ArgumentParser(prog="specter_motion")
    p.add_argument("--engine", choices=["mock", "ardy", "replay"], default="mock")
    p.add_argument("--clips", nargs="*", default=[], help="replay: ARDY .npz clips to play")
    p.add_argument("--host", default="127.0.0.1")
    p.add_argument("--port", type=int, default=7880)
    p.add_argument("--model", default="soma", help="ARDY model nickname")
    p.add_argument("--no-text-encoder", action="store_true", help="ARDY: skip the 8B text encoder")
    p.add_argument("--cache-dir", default="embedding-cache", help="ARDY: prompt embedding cache")
    p.add_argument("--diffusion-steps", type=int, default=None)
    p.add_argument("--history-frames", type=int, default=None, help="ARDY: past frames fed back (default: shortest, reacts fastest)")
    p.add_argument("--prompt", default="stands idle, breathing, shifting weight")
    p.add_argument("--exit-with-stdin", action="store_true", help="exit when standard input closes")
    args = p.parse_args()
    if args.exit_with_stdin:
        _exit_when_stdin_closes()
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(name)s %(message)s")

    if args.engine == "replay":
        from .engines import ReplayEngine

        engine = ReplayEngine(args.clips)
    elif args.engine == "mock":
        from .engines import MockEngine

        engine = MockEngine()
    else:
        from .engines import ArdyEngine

        engine = ArdyEngine(
            model=args.model,
            text_encoder=not args.no_text_encoder,
            cache_dir=args.cache_dir,
            diffusion_steps=args.diffusion_steps,
            history_frames=args.history_frames,
        )
    from .engines import Intent

    engine.set_intent(Intent(prompt=args.prompt))
    service = MotionService(engine)
    service.intent = Intent(prompt=args.prompt)
    web.run_app(service.app(), host=args.host, port=args.port)


if __name__ == "__main__":
    main()
