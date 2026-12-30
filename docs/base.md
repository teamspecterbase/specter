# Wallet and services on Base

Every agent has these from the first start. There is nothing to install and nothing to put in its file.

| Service | What it does | Sign-in |
| --- | --- | --- |
| **Wallet** | Your Coinbase Wallet: balances, history, send, swap, sign, pay for online services, and the apps on Base such as Uniswap, Morpho and Aerodrome. This is what used to be called Base MCP | Once, in your browser |
| **Paid services** | Base's intent router: finds services paid per call (search, scraping, weather, images, data), compares what AI models cost, prepares quotes | None |
| **Documentation** | Base's documentation, for agents that build there | None |

They are the servers at `wallet-mcp.coinbase.com`, `api.base.org/mcp` and `docs.base.org/mcp`.

## Connecting your wallet

**Settings > Wallet and services on Base > Connect**, or just ask the agent for something that needs a wallet: a card with the button comes up. Your wallet opens in a new tab, and you allow the connection there.

- Do it on the computer the agent runs on. An agent on a server cannot be connected to a wallet this way.
- All agents on that computer share the connection.
- **Disconnect** hands the pass back and deletes it here.

## Money

1. Looking (balances, prices, history) goes without a question.
2. For everything else the agent asks first, and the card shows exactly what: who, how much, which token. This holds even when commands may run without asking. *Never* for commands also means never here. There is no "always allow".
3. Then your wallet asks you as well. A card with the link comes up, and nothing is signed before you approve there.

In Coinbase's settings you can give an agent a wallet of its own that spends up to a limit without asking. If you connect that kind, step 3 falls away. Step 2 stays.

On its own (waking up, a scheduled automation) an agent can look, but not spend. A tool Coinbase adds later counts as spending until Specter knows it.

If the connection breaks while something is being sent, the agent does not try again. It checks the history first.

Transactions cannot be undone. The apps are made by others, and agents make mistakes: check the amount and the address in your wallet.

## For the agent

All those tools together would take more room than the rest of its instructions, so it has two instead of dozens:

| Tool | |
| --- | --- |
| `base_tools` | Lists what a service can do, or the arguments of one tool |
| `use_base` | Uses one: `service`, `tool`, `arguments` |

## Builder Code

A [Builder Code](https://docs.base.org/specifications/builder-codes/overview) is a few bytes at the end of a contract call that tell Base which app it was made with. Contracts do not read them. They cost a tiny amount of gas and show publicly that Specter was used.

- They go on contract calls an agent puts together on Base (deposits, loans, swaps through an app) and on quotes from Base's router. The permission card says so each time.
- Plain sends and swaps with the wallet's own tools have no place for them. Neither do contracts that may not take extra data: those are left as they are.
- The code is `BUILDER_CODE` in `specter/base/builder.py`. While it is empty, nothing is added. `SPECTER_BUILDER_CODE` sets another one, for a project of your own, or `off`.

## Privacy

At startup the agent asks the two services without a sign-in what they offer. What it looks up there goes to Base; what it does with the wallet goes to Coinbase. The pass is in `~/.specter/base/wallet.json`, readable only by you. It never goes to the page, the agent or the model.

## Switching it off

In Settings, or `tools: {base: {enabled: false}}` in the agent's file, or `SPECTER_BASE=0` for all agents. Then nothing connects, and the two tools are gone.
