# What Specter is built on

Specter itself is [Apache-2.0](LICENSE). This page lists what comes with it or is downloaded by it under
other terms. It is a summary made on 28 December 2026 to help you find the right page, not legal advice;
the linked licenses are what counts.

## In this repository

| What | License |
|---|---|
| Bistro scene (`workstation/environments/bistro`) | [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/), Amazon Lumberyard. Credit and changes in [CREDITS.md](workstation/environments/CREDITS.md) |
| Studio office scene (`workstation/environments/studio-office`) | [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/), Arun Babu. Credit and changes in [CREDITS.md](workstation/environments/CREDITS.md) |
| Skeleton layout and idle stance (`motion/specter_motion/data`) | The layout is from [ARDY](https://github.com/nv-tlabs/ardy)'s code, Apache-2.0, © NVIDIA. The stance was generated with ARDY |
| Rook's built-in body | MakeHuman, CC0 |
| Inter, JetBrains Mono, Azeret Mono fonts | SIL Open Font License 1.1 |

## Installed by Setup

The packages are listed in `pyproject.toml`, `motion/pyproject.toml` and `workstation/package-lock.json`.
Nearly all are MIT, BSD, ISC or Apache-2.0. Worth knowing:

- `python-telegram-bot` is LGPL-3.0 and `certifi` is MPL-2.0. Specter uses them unchanged.
- `pymupdf` (reading PDFs) is AGPL-3.0. It is **not** installed unless you ask for the extra `pdf` or `full`.
  The `Dockerfile` installs `full`: if you offer that image to others as a service, read its license first.
- The free voices come from Microsoft Edge's online reader, which has no official interface for other programs.
  They may stop working. Cartesia and OpenAI voices are official, and need your own key.

## Downloaded only if you install ARDY (`specter ardy`)

Specter does not contain or pass on any of these. The installer fetches them to your computer, under your
own Hugging Face account, and you accept their terms.

**ARDY code**: [Apache-2.0](https://github.com/nv-tlabs/ardy/blob/main/LICENSE).

**ARDY motion model** (`nvidia/ARDY-SOMA-RP-30FPS-Horizon60`): NVIDIA's open model terms. The project page names
the [NVIDIA Open Model Agreement](https://www.nvidia.com/en-us/agreements/enterprise-software/nvidia-open-model-agreement/)
of April 2026, while the file next to the weights is the earlier
[NVIDIA Open Model License Agreement](https://www.nvidia.com/en-us/agreements/enterprise-software/nvidia-open-model-license/).
Both allow commercial use and redistribution, and NVIDIA claims no ownership of what the model generates.
If you pass the weights on, include the license and its notice. The earlier one also ends your rights if you
bypass a safety guardrail without a replacement, and asks for use in line with NVIDIA's Trustworthy AI terms.

**Text encoder** (`meta-llama/Meta-Llama-3-8B-Instruct`, with the LLM2Vec adapters from McGill NLP, MIT): the
[Meta Llama 3 Community License](https://dev.meta.ai/llama/llama3/license) and its
[acceptable use policy](https://llama.meta.com/llama3/use-policy). For you as a user: you ask Meta for access
yourself, you may not use it to improve other language models, and very large companies (over 700 million
monthly users at its release) need a separate license. If you **distribute a product or service that uses it**,
you also have to include the license and show "Built with Meta Llama 3".

> Built with Meta Llama 3, when ARDY is installed.
> Meta Llama 3 is licensed under the Meta Llama 3 Community License, Copyright © Meta Platforms, Inc. All Rights Reserved.

## Your own files

Characters from Mixamo and most marketplaces may be used in your projects but not redistributed as raw files.
Put them in `workstation/shells/<agent>/models/private/`, which git ignores.
