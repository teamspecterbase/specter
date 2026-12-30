# Security

## Reporting a problem

Please report it privately: **[Report a vulnerability](https://github.com/teamspecterbase/specter/security/advisories/new)**
(the Security tab of this repository). Do not open a public issue, and do not include real keys.
Say what someone could do, how to make it happen, and which version you have (`specter version`).
You will get an answer there, and credit in the release notes if you want it.

Fixes go into the newest release. Older ones are not patched; `specter update` is the way to get them.

## What protects you

- **The agent asks.** Commands, programs, messages and connected services wait for your answer. What that
  covers, and what it does not, is in [docs/safety-and-cost.md](docs/safety-and-cost.md). An allowed command
  runs as you, without a sandbox.
- **Other websites are kept out.** A page open in your browser can try to reach `localhost`. The app, the agent and the
  motion service turn such requests away, and the app does not load inside another site's page.
- **The app is for this computer.** It answers on `localhost`. A headset on your network gets in with
  a six-digit code that only this computer shows. Each code lets one device in, once, and lasts ten minutes. Five
  wrong ones, and there is no code until you ask for a new one. Delete `workstation/.runtime/surface-token` and
  restart to shut out every device you let in.
- **Keys stay here.** They are in `.env` and `workstation/.runtime`, which git ignores, and are never sent to the
  page. `specter report` leaves them out.
- **`specter live`** needs the token in `workstation/.runtime`. Any program that can read your files can read it,
  and can then run code in the open app.

## If you host an entity somewhere else

- Keep credentials in the host's secret store, never in entity YAML.
- Give every public entity bridge its own `SPECTER_BRIDGE_TOKEN`. It goes in a header, not in the address.
- In a container of its own the agent does not ask before running commands. Set `SPECTER_TOOL_APPROVAL=never`
  if it should not run any.
- `.specter` exports hold everything the agent remembers. They are checked for damage, but not encrypted or signed.
