# Hardware

GPU VRAM requirements and model sizing.

This page is about running the model on your own computer. With an API brain, no graphics card is needed for it.

Specter uses Ollama for local inference. VRAM requirements depend on which models you run and how large a context window you need.

## GPU VRAM guide

  #### Minimum (~8 GB)
    **Example GPUs:** RX 7600 8 GB, RTX 3050 8 GB, Arc A770 8 GB

    Smaller or quantized models only. Use aggressive quantization or point reflex at `gemma4:e4b` in entity YAML to lighten load. CPU-only via Ollama works for experiments but expect slow turns.
  
  #### Recommended (~16 GB)
    **Example GPUs:** RTX 4060 Ti 16 GB, RTX 4070 Ti Super 16 GB, RX 6800 XT 16 GB

    The common target for the default Specter stack. Runs `gemma4:26b` for both reflex and deliberate reasoning (same weights, one model loaded). The soma noise engine reuses the reflex model at zero extra VRAM cost. Close other GPU-heavy apps if near the limit.
  
  #### Comfortable (24+ GB)
    **Example GPUs:** RTX 3090 24 GB, RTX 4090 24 GB, RX 7900 XTX 24 GB

    Comfortable dual-model setups with headroom. Room for larger context windows, higher thinking budgets, or a dedicated noise model without juggling VRAM.
  
  #### Spacious (32+ GB)
    **Example GPUs:** RTX 5090 32 GB, professional cards

    Room for larger deliberate models, extended context (64K+), or separate deliberate weights alongside the reflex model.
  

## Default models

| Model | Role | Approx. VRAM |
|---|---|---|
| `gemma4:26b` | Reflex + deliberate chat | ~16 GB |
| `nomic-embed-text` | Memory similarity embeddings | ~274 MB |

The embedding model loads on demand alongside the chat model — there is no separate embedding service. Both reflex and deliberate use the same weights with different token budgets, so only one model needs to be loaded at a time.

## Optional models

| Model | Role | When to use |
|---|---|---|
| `gemma4:e4b` | Fast reflex layer | Tight VRAM (~8 GB setups). Set as `cognition.reflex_model` in entity YAML. |
| `gemma3:1b` | Dedicated noise model | Different character of inner voice. Set in `soma.noise.model`. Costs extra VRAM. |

## Context window and VRAM

Larger context windows use more memory. The default is `max_context_tokens: 16384` (16K). Rook ships with 32768 (32K), a good balance for 16 GB cards.

```yaml
cognition:
  max_context_tokens: 65536   # 64K — needs more VRAM headroom
```

## Ollama settings

For single-GPU setups, these defaults prevent overcommitting.

```env
OLLAMA_MAX_LOADED_MODELS=1
OLLAMA_KEEP_ALIVE=60s
OLLAMA_CONTEXT_LENGTH=16384
OLLAMA_NUM_PARALLEL=1
```

On Windows, `scripts/ollama-reset.ps1` stops everything, clears stale Ollama processes and applies them:

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File .\scripts\ollama-reset.ps1
```

## MoE note

Gemma 4 uses a Mixture-of-Experts architecture. Active parameters per token are lower than the full model size, so actual VRAM usage during inference can be less than the raw parameter count suggests. Real-world fit depends on context length, thinking budget, quantization level, and concurrent platform activity.
