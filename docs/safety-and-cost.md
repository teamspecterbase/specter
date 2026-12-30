# What the agent may do, and what it costs

## On your computer

The agent has tools: a shell, Python, a browser, messages. On a personal computer it asks before it uses the ones that matter.

| Without asking | Asks you first |
| --- | --- |
| Talk, move, use the room | Run a command, or leave one running |
| Search the web, read public pages | Run a Python or JavaScript program |
| Remember things | Send a message or post somewhere |
| Read and write files in its own folder | Open a PDF, log or file outside its own folder |
| | Click or type on web pages and remote desktops |
| Check your wallet's balances and prices | Send, sign, swap or pay with your wallet |
| | Use a connected MCP server, or control a device in your home |
| | Update Specter itself |

A card shows exactly what it wants to do. **Allow once** covers that one time. **Always allow this command** covers the same command, letter for letter, and is listed in Settings where you can take it back. Programs, messages and everything else are asked about each time. No answer in two minutes means no. After one no, it does not ask again in the same turn.

When it is on its own (waking up, a scheduled automation) it never asks. It may use commands you allowed for good, and nothing else on the list.

### Your wallet

Money is asked about every time, even when *Allow without asking* is on for commands, and your wallet asks you again. An agent on its own cannot spend. See [Wallet and services on Base](base.md).

### Screens

The pages on its screens run in a browser of its own, without a window. It starts empty every time: signed in nowhere, and with nothing from the browser you use.

- Public web pages and files from its own folder: it opens them without asking.
- An app on this computer or your home network (`localhost:5173`): it asks first. *Always allow this app* covers that one address. A web page that tries to go there by itself is stopped.
- Clicking and typing on a public site: it asks once for each site, for as long as that screen is up. On its own pages and apps you allowed, it does not ask.
- It can never open the workstation itself on a screen, so it cannot press *Allow*.

What is on a screen can be seen by the agent, and by the model it thinks with, when it looks at it. That goes for a page you signed in to there and for a window of yours you share, too.

- **Its own folder** is `.specter/entities/<name>/workspace` in your user folder. `SPECTER_EXECUTION_WORKSPACE_DIR` chooses another one.
- **Your keys** are left out of the environment that commands and programs see. The agent has no tool that changes these settings.
- **Your home network** is off limits to its web tools: they refuse addresses on this computer and the local network. `SPECTER_WEB_ALLOW_PRIVATE=1` turns that off.
- An allowed command runs with your own Windows or Linux account. It is not in a sandbox. Read it before you allow it.

Settings > *What the agent may do on this computer* has three choices: ask each time, allow without asking, never. `SPECTER_TOOL_APPROVAL` (`ask`, `allow` or `never`) overrides it. In `specter talk`, the question appears in the terminal. In a container of its own (Railway), the agent decides by itself.

## Model use

With an API model, Settings > *Model use* and the status bar show today's tokens and an estimated cost.

- **Daily limit.** 3 million tokens to start with. At the limit the agent says so and stops until midnight. Things it does on its own can use at most half of it, so there is always room to talk.
- **Moods and thoughts of its own** call the model without anyone asking. With an API model they run only while you are talking and for 15 minutes after, and they use the provider's small model where there is one (Claude Haiku, GPT Luna, Gemini Flash). *Always* also lets it wake up and start things itself. *Off* stops them.
- **Speaking first.** It may greet you, or say one thing in a lull. Then it waits until you answer. *Off* stops this too.
- **The estimate** uses the list prices written in `specter/inference/usage.py`, or the amount the provider reports (OpenRouter). It counts text the provider had cached at its lower price when the provider says so. The daily limit still counts every token. It does not know about other discounts or taxes, and it leaves out memory search, which costs a tiny fraction of the rest.

A local model costs nothing per message, so there it is *Always* and there is no limit.
