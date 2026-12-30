# Hosted inference

Run the brain at a model provider. Everything else stays on your computer.

This is what `specter setup` suggests first, and it works on any computer. It also leaves the graphics card free to move
the body. To run the model yourself, see [Local](deploy-local.md).

## What leaves your computer

The provider gets the model prompts and, for memory search, the text to embed. Identity, memory, relationships, tools and
the world bridge stay in the local runtime. The API key is kept in `.env` or `workstation/.runtime`, which git ignores, and
is never sent to the page. Web and messaging tools make their own network calls.

Cost and data handling are between you and the provider. For the daily limit and the estimate in the status bar, see
[what it costs](safety-and-cost.md#model-use).

## Setting it up

In the app: the cog at the bottom left. On Windows, `specter brain` asks again from the terminal. Anywhere:

```bash
uv run specter setup --profile hosted
```

It asks for the provider, model and key, and checks that they work.

## Providers

| `SPECTER_INFERENCE_PROVIDER` | Key |
|---|---|
| `openai` | `OPENAI_API_KEY` |
| `anthropic` | `ANTHROPIC_API_KEY` |
| `gemini` | `GEMINI_API_KEY` |
| `openrouter` | `OPENROUTER_API_KEY` |
| `xai` | `XAI_API_KEY` |
| `groq` | `GROQ_API_KEY` |
| `together` | `TOGETHER_API_KEY` |
| `fireworks` | `FIREWORKS_API_KEY` |
| `mistral` | `MISTRAL_API_KEY` |
| `deepseek` | `DEEPSEEK_API_KEY` |
| `venice` | `VENICE_API_KEY` |
| `custom` | The variable named in `SPECTER_INFERENCE_API_KEY_ENV` |

Addresses are built in. `custom` is any OpenAI-compatible endpoint: set `SPECTER_INFERENCE_BASE_URL` to its whole API
prefix, such as `https://provider.example/v1`. OpenAI is called through its Responses API, the others through
OpenAI-compatible chat.

## Memory search

Finding old memories needs an embedding model that returns 768 numbers, the width memories are stored in.

- **OpenAI** uses `text-embedding-3-small` at that width.
- **Anthropic** has no embeddings. Memory search uses OpenAI when `OPENAI_API_KEY` is set, and is off otherwise.
- **The others** need an exact model ID in `SPECTER_EMBEDDING_MODEL`. Setup suggests one for Venice.

When you switch provider in the running app, the embedding route is checked first. If the check fails, the entity stays
on the brain it had.

## In `.env`

```env
SPECTER_DEPLOYMENT_MODE=local
SPECTER_INFERENCE_PROVIDER=openai
SPECTER_INFERENCE_MODEL=<a model ID from the provider>
SPECTER_EMBEDDING_MODEL=text-embedding-3-small
SPECTER_INFERENCE_PASS_NUM_CTX=false
OPENAI_API_KEY=...
```

| Variable | Purpose |
|---|---|
| `SPECTER_INFERENCE_MODEL` | The chat model. It wins over the models named in the entity's YAML, which are local ones |
| `SPECTER_INFERENCE_PASS_NUM_CTX` | Keep it `false`. Hosted APIs reject this Ollama setting |
| `SPECTER_INFERENCE_TIMEOUT` | Seconds before a request is given up |
| `SPECTER_INFERENCE_BASE_URL` | Another address for the provider. It may include `/v1` or leave it out |
| `SPECTER_INFERENCE_API_KEY_ENV` | Read the key from another variable |

The same settings exist in YAML under `inference:` ([Configuration](configuration.md#inference)). Environment variables win.

## On Railway

Set the same variables on the worker. The home gateway and tunnel are not needed. See [Hybrid on Railway](deploy-hybrid-railway.md).
