"""Drive the motion service through a short scripted sequence (used to record demos)."""

import asyncio
import json
import sys

import aiohttp

TIMELINE = [
    (0.0, {"prompt": "stands idle, breathing, shifting weight"}),
    (4.0, {"prompt": "looks around, restless and impatient"}),
    (8.0, {"prompt": "waves at someone across the street"}),
    (12.0, {"prompt": "crosses his arms, guarded"}),
    (16.0, {"prompt": "walks toward the camera", "target": [0.0, 1.6]}),
    (20.0, {"prompt": "stands idle, tired, slumping a little"}),
]


async def main(url: str) -> None:
    async with aiohttp.ClientSession() as s:
        async with s.ws_connect(url + "?frames=0") as ws:
            start = asyncio.get_event_loop().time()
            for at, intent in TIMELINE:
                delay = at - (asyncio.get_event_loop().time() - start)
                if delay > 0:
                    await asyncio.sleep(delay)
                await ws.send_str(json.dumps({"type": "intent", **intent}))
                print(f"{at:5.1f}s  {intent['prompt']}", flush=True)
            await asyncio.sleep(4)


if __name__ == "__main__":
    asyncio.run(main(sys.argv[1] if len(sys.argv) > 1 else "ws://127.0.0.1:7880/"))
