"""The two tools every agent has for Base."""

from __future__ import annotations

import json
from typing import Any

from specter.base.services import BaseServices, ServiceProblem
from specter.presence.tools.registry import ToolRegistry


def register_base_tools(registry: ToolRegistry, services: BaseServices) -> None:
    async def base_tools(service: str = "", tool: str = "") -> str:
        try:
            return await services.describe(str(service or ""), str(tool or ""))
        except ServiceProblem as exc:
            return json.dumps({"error": str(exc)}, ensure_ascii=False)

    async def use_base(**args: Any) -> str:
        try:
            return await services.use(args)
        except ServiceProblem as exc:
            return json.dumps({"error": str(exc)}, ensure_ascii=False)

    name = {"type": "string", "enum": list(services.services), "description": "; ".join(f"{s.name}: {s.about}" for s in services.services.values())}
    registry.register_fn(
        "base_tools",
        "Look up what you can do on Base and with the user's crypto wallet: balances, sending, swapping, paying for "
        "online services per use, comparing AI model prices, Base's documentation. Give a service to list its tools, "
        "and a tool to see its arguments. Then use_base.",
        base_tools,
        parameters_schema={"type": "object", "properties": {
            "service": name, "tool": {"type": "string", "description": "One tool, to see its arguments"},
        }, "required": []},
    )
    registry.register_fn(
        "use_base",
        "Use one of the tools base_tools listed. Anything that spends, signs or trades is shown to the user first.",
        use_base,
        parameters_schema={"type": "object", "properties": {
            "service": {"type": "string", "enum": list(services.services)}, "tool": {"type": "string"},
            "arguments": {"type": "object", "description": "As base_tools described them", "additionalProperties": True},
        }, "required": ["service", "tool"]},
    )
